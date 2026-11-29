/**
 * Background execution facade: use the DSH native `ctx.jobs` registry when it
 * is available, otherwise fall back to the built-in bounded CLI queue.
 *
 * The public surface matches {@link CliTaskQueue} so tools, RPC, and config
 * management stay unchanged.
 *
 * @module dsh-agent-router/lib/job-runner
 */

import { CliTaskQueue } from './task-queue.js'

export const ROUTER_JOB_KIND = 'router-cli'

function snapshotOf(record) {
  const now = Date.now()
  const base = record.startedAt || record.createdAt
  const end = record.finishedAt || now
  return {
    runId: record.runId,
    parentSessionId: record.parentSessionId,
    description: record.description,
    tier: record.tier,
    backend: record.backend,
    status: record.status,
    progress: record.progress,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    elapsedMs: Math.max(0, end - base),
    ...(record.jobId ? { jobId: record.jobId } : {}),
  }
}

export class RouterJobRunner {
  /**
   * @param {{ ctx: any, maxConcurrent?: number, useNativeJobs?: boolean }} options
   */
  constructor({ ctx, maxConcurrent, useNativeJobs = true } = {}) {
    this.ctx = ctx
    this.useNativeJobs = useNativeJobs !== false
    this.fallback = new CliTaskQueue({ maxConcurrent })
    this.records = new Map()
    this.disposed = false
  }

  get jobsService() {
    try {
      return this.ctx?.get?.('jobs')
    } catch {
      return undefined
    }
  }

  setMaxConcurrent(n) {
    this.fallback.setMaxConcurrent(n)
  }

  setUseNativeJobs(enabled) {
    this.useNativeJobs = enabled !== false
  }

  /**
   * @param {{
   *   runId: string,
   *   parentSessionId?: string,
   *   description: string,
   *   tier: string,
   *   backend: string,
   *   toolCall?: { callId: string, rootCallId: string },
   *   execute: (ctx: { signal: AbortSignal, updateProgress: (note: string) => void }) => Promise<any>,
   *   onUpdate?: (job: any) => void,
   *   onDone?: (job: any, outcome: any, error?: unknown) => void,
   * }} spec
   */
  enqueue(spec) {
    if (this.disposed) throw new Error('RouterJobRunner is disposed')
    const service = this.jobsService
    if (this.useNativeJobs && service && typeof service.start === 'function') {
      try {
        return this.#enqueueNative(service, spec)
      } catch {
        // Native preflight refused (no attached controller, owner gone, ...):
        // fall back to the process-local queue.
      }
    }
    return this.fallback.enqueue(spec)
  }

  #enqueueNative(service, spec) {
    const record = {
      runId: spec.runId,
      jobId: null,
      parentSessionId: spec.parentSessionId || null,
      description: spec.description,
      tier: spec.tier,
      backend: spec.backend,
      status: 'running',
      progress: 'Running…',
      createdAt: Date.now(),
      startedAt: Date.now(),
      finishedAt: null,
      controller: new AbortController(),
    }
    this.records.set(spec.runId, record)

    const emit = () => {
      try {
        spec.onUpdate?.(snapshotOf(record))
      } catch {
        // Progress observers must not break the job lifecycle.
      }
    }

    const jobId = service.start({
      kind: ROUTER_JOB_KIND,
      label: `${spec.runId}: ${spec.description || spec.backend || 'router cli'}`,
      ...(record.parentSessionId ? { owner: record.parentSessionId } : {}),
      ...(spec.toolCall ? { toolCall: spec.toolCall } : {}),
      run: (job) => {
        record.jobId = job.id
        const reportProgress = (note) => {
          record.progress = String(note || '').slice(0, 180)
          try {
            job.updateProgress(record.progress)
          } catch {
            // The ring may already be closed during teardown.
          }
          emit()
        }
        reportProgress(record.progress)

        const done = (async () => {
          try {
            const outcome = await spec.execute({
              signal: record.controller.signal,
              updateProgress: reportProgress,
            })
            if (record.status === 'cancelled') {
              try {
                spec.onDone?.(snapshotOf(record), { ok: false, error: record.progress })
              } catch {
                // Completion observers must not break settlement.
              }
              return { status: 'killed', detail: record.progress }
            }
            record.status = outcome?.ok ? 'completed' : 'failed'
            record.progress = outcome?.ok
              ? 'Completed'
              : String(outcome?.error || 'Failed').slice(0, 180)
            record.finishedAt = Date.now()
            if (outcome?.output) {
              try {
                job.append(String(outcome.output))
              } catch {
                // Settlement may have closed the ring first.
              }
            }
            try {
              spec.onDone?.(snapshotOf(record), outcome)
            } catch {
              // Completion observers must not break settlement.
            }
            return {
              status: record.status === 'completed' ? 'completed' : 'failed',
              ...(outcome?.ok ? {} : { detail: record.progress }),
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (record.status === 'cancelled') {
              try {
                spec.onDone?.(snapshotOf(record), { ok: false, error: record.progress }, error)
              } catch {
                // Completion observers must not break settlement.
              }
              return { status: 'killed', detail: record.progress }
            }
            record.status = 'failed'
            record.progress = message.slice(0, 180)
            record.finishedAt = Date.now()
            try {
              spec.onDone?.(snapshotOf(record), { ok: false, error: message }, error)
            } catch {
              // Completion observers must not break settlement.
            }
            return { status: 'failed', detail: message }
          } finally {
            if (!record.finishedAt) record.finishedAt = Date.now()
            this.#trim()
          }
        })()

        return {
          cancel: (reason) => {
            if (record.status !== 'running' && record.status !== 'queued') return
            record.status = 'cancelled'
            record.progress = String(reason || 'cancelled').slice(0, 180)
            record.finishedAt = Date.now()
            emit()
            try {
              record.controller.abort(new Error(record.progress))
            } catch {
              // Aborting an already-settled signal is harmless.
            }
          },
          done,
        }
      },
    })

    record.jobId = jobId
    return snapshotOf(record)
  }

  get(runId) {
    const record = this.records.get(runId)
    if (record) return snapshotOf(record)
    return this.fallback.get(runId)
  }

  listActive() {
    const active = []
    for (const record of this.records.values()) {
      if (record.status === 'queued' || record.status === 'running') {
        active.push(snapshotOf(record))
      }
    }
    return [...active, ...this.fallback.listActive()]
  }

  cancel(runId, reason = 'cancelled by caller') {
    const record = this.records.get(runId)
    if (!record) return this.fallback.cancel(runId, reason)
    if (record.status !== 'running' && record.status !== 'queued') {
      return { found: true, cancelled: false, status: record.status }
    }
    const service = this.jobsService
    if (record.jobId && typeof service?.kill === 'function') {
      try {
        service.kill(record.jobId, record.parentSessionId || undefined, reason)
      } catch {
        // Fall through to the local abort below.
      }
    }
    record.status = 'cancelled'
    record.progress = String(reason || 'cancelled').slice(0, 180)
    record.finishedAt = Date.now()
    try {
      record.controller.abort(new Error(record.progress))
    } catch {
      // Aborting an already-settled signal is harmless.
    }
    return { found: true, cancelled: true, status: record.status }
  }

  cancelByParent(parentSessionId, reason = 'parent session disposed') {
    if (!parentSessionId) return 0
    let count = 0
    for (const record of this.records.values()) {
      if (record.parentSessionId === parentSessionId && (record.status === 'running' || record.status === 'queued')) {
        if (this.cancel(record.runId, reason).cancelled) count++
      }
    }
    count += this.fallback.cancelByParent(parentSessionId, reason)
    return count
  }

  dispose() {
    this.disposed = true
    for (const record of [...this.records.values()]) {
      if (record.status === 'running' || record.status === 'queued') {
        this.cancel(record.runId, 'plugin unloaded')
      }
    }
    this.fallback.dispose()
  }

  #trim() {
    if (this.records.size <= 100) return
    for (const [runId, record] of this.records) {
      if (this.records.size <= 60) break
      if (record.status !== 'queued' && record.status !== 'running') {
        this.records.delete(runId)
      }
    }
  }
}
