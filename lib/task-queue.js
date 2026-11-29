/**
 * Bounded-concurrency asynchronous CLI task queue for `dsh-agent-router`.
 * Manages queued / running background dispatches, cancellation, and parent cleanup.
 *
 * @module dsh-agent-router/lib/task-queue
 */

export class CliTaskQueue {
  /**
   * @param {{ maxConcurrent?: number }} [options]
   */
  constructor(options = {}) {
    this.maxConcurrent = Math.max(1, Number(options.maxConcurrent ?? 3))
    this.jobs = new Map()
    this.pendingIds = []
    this.runningIds = new Set()
    this.disposed = false
  }

  setMaxConcurrent(n) {
    const parsed = Math.max(1, Number(n || 3))
    this.maxConcurrent = parsed
    this.#pump()
  }

  /**
   * Enqueue a background CLI task.
   * @param {{
   *   runId: string,
   *   parentSessionId?: string,
   *   description: string,
   *   tier: string,
   *   backend: string,
   *   execute: (ctx: { signal: AbortSignal, updateProgress: (note: string) => void }) => Promise<any>,
   *   onUpdate?: (job: any) => void,
   *   onDone?: (job: any, outcome: any, error?: unknown) => void,
   * }} spec
   */
  enqueue(spec) {
    if (this.disposed) {
      throw new Error('CliTaskQueue is disposed')
    }
    const controller = new AbortController()
    const job = {
      runId: spec.runId,
      parentSessionId: spec.parentSessionId || null,
      description: spec.description,
      tier: spec.tier,
      backend: spec.backend,
      status: 'queued',
      progress: 'Queued',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      controller,
      execute: spec.execute,
      onUpdate: spec.onUpdate,
      onDone: spec.onDone,
    }
    this.jobs.set(spec.runId, job)
    this.pendingIds.push(spec.runId)
    this.#pump()
    return this.snapshotOf(job)
  }

  snapshotOf(job) {
    if (!job) return null
    const now = Date.now()
    const base = job.startedAt || job.createdAt
    const end = job.finishedAt || now
    return {
      runId: job.runId,
      parentSessionId: job.parentSessionId,
      description: job.description,
      tier: job.tier,
      backend: job.backend,
      status: job.status,
      progress: job.progress,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      elapsedMs: Math.max(0, end - base),
    }
  }

  get(runId) {
    return this.snapshotOf(this.jobs.get(runId))
  }

  listActive() {
    const out = []
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        out.push(this.snapshotOf(job))
      }
    }
    return out
  }

  cancel(runId, reason = 'cancelled by caller') {
    const job = this.jobs.get(runId)
    if (!job) return { found: false, cancelled: false }
    if (job.status !== 'queued' && job.status !== 'running') {
      return { found: true, cancelled: false, status: job.status }
    }
    const wasQueued = job.status === 'queued'
    job.status = 'cancelled'
    job.progress = reason
    job.finishedAt = Date.now()
    if (wasQueued) {
      const idx = this.pendingIds.indexOf(runId)
      if (idx >= 0) this.pendingIds.splice(idx, 1)
      try { job.onUpdate?.(this.snapshotOf(job)) } catch {}
      try { job.onDone?.(this.snapshotOf(job), { ok: false, error: reason }, undefined) } catch {}
      this.#trimFinished()
    } else {
      job.controller.abort(new Error(reason))
    }
    return { found: true, cancelled: true, status: job.status }
  }

  cancelByParent(parentSessionId, reason = 'parent session disposed') {
    if (!parentSessionId) return 0
    let count = 0
    for (const job of this.jobs.values()) {
      if (job.parentSessionId === parentSessionId && (job.status === 'queued' || job.status === 'running')) {
        if (this.cancel(job.runId, reason).cancelled) count++
      }
    }
    return count
  }

  dispose() {
    this.disposed = true
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        this.cancel(job.runId, 'plugin unloaded')
      }
    }
  }

  #pump() {
    while (!this.disposed && this.runningIds.size < this.maxConcurrent && this.pendingIds.length > 0) {
      const nextId = this.pendingIds.shift()
      const job = this.jobs.get(nextId)
      if (!job || job.status !== 'queued') continue
      this.#start(job)
    }
  }

  #start(job) {
    job.status = 'running'
    job.startedAt = Date.now()
    job.progress = 'Running…'
    this.runningIds.add(job.runId)
    try { job.onUpdate?.(this.snapshotOf(job)) } catch {}

    const updateProgress = (note) => {
      if (job.status !== 'running') return
      job.progress = String(note || '').slice(0, 180)
      try { job.onUpdate?.(this.snapshotOf(job)) } catch {}
    }

    Promise.resolve()
      .then(() => job.execute({ signal: job.controller.signal, updateProgress }))
      .then(
        (outcome) => {
          this.runningIds.delete(job.runId)
          if (job.status !== 'cancelled') {
            job.status = outcome?.ok ? 'completed' : 'failed'
            job.finishedAt = Date.now()
            job.progress = outcome?.ok ? 'Completed' : (outcome?.error || 'Failed').slice(0, 180)
          }
          try { job.onDone?.(this.snapshotOf(job), outcome, undefined) } catch {}
        },
        (err) => {
          this.runningIds.delete(job.runId)
          if (job.status !== 'cancelled') {
            job.status = 'failed'
            job.finishedAt = Date.now()
            job.progress = (err instanceof Error ? err.message : String(err)).slice(0, 180)
          }
          try { job.onDone?.(this.snapshotOf(job), { ok: false, error: job.progress }, err) } catch {}
        },
      )
      .finally(() => {
        this.#trimFinished()
        this.#pump()
      })
  }

  #trimFinished() {
    if (this.jobs.size <= 100) return
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= 60) break
      if (job.status !== 'queued' && job.status !== 'running') {
        this.jobs.delete(id)
      }
    }
  }
}
