/**
 * Persistent run ledger and circuit-breaker cooldown state.
 * Zero external dependencies; atomic file writes with graceful memory fallback.
 * @module dsh-agent-router/lib/ledger
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { CONFIG_LIMITS, clampInt, normalizeLedgerFile } from './config-limits.js'

export const DEFAULT_COOLDOWN_MS = CONFIG_LIMITS.cooldownMs.default
export const DEFAULT_MAX_RUNS = CONFIG_LIMITS.maxRuns.default

/** Block the current thread for a few milliseconds during a rename retry. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function defaultLedgerPath() {
  const base = process.env.DSH_AGENT_ROUTER_DIR || join(homedir(), '.dsh', 'agent-router')
  return join(base, 'state.json')
}

export function routeKey(candidate) {
  if (!candidate) return 'unknown'
  if (candidate.kind === 'dsh') {
    return `dsh:${candidate.provider}/${candidate.model}`
  }
  if (candidate.kind === 'cli') {
    return candidate.model ? `cli:${candidate.backend}:${candidate.model}` : `cli:${candidate.backend}`
  }
  return String(candidate)
}

export class RouterStore {
  /**
   * @param {{ filePath?: string, maxRuns?: number, cooldownMs?: number, logger?: { warn?: (m: string) => void } }} [options]
   */
  constructor(options = {}) {
    this.filePath = options.filePath ?? defaultLedgerPath()
    this.maxRuns = clampInt(options.maxRuns, CONFIG_LIMITS.maxRuns)
    this.cooldownMs = clampInt(options.cooldownMs, CONFIG_LIMITS.cooldownMs)
    this.logger = options.logger
    this.state = { version: 1, cooldowns: {}, runs: [], config: null, routeMetrics: {} }
    this.load()
  }

  load() {
    if (!this.filePath) return
    let raw
    try {
      raw = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger?.warn?.(`dsh-agent-router: ledger is unreadable: ${error instanceof Error ? error.message : String(error)}`)
      }
      return
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('ledger must be a JSON object')
      }
    } catch (error) {
      this.quarantine(error instanceof Error ? error.message : String(error))
      return
    }
    this.state = {
      version: 1,
      cooldowns: parsed.cooldowns && typeof parsed.cooldowns === 'object' ? parsed.cooldowns : {},
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      config: parsed.config && typeof parsed.config === 'object' ? parsed.config : null,
      routeMetrics: parsed.routeMetrics && typeof parsed.routeMetrics === 'object' ? parsed.routeMetrics : {},
    }
  }

  /**
   * Move a corrupt ledger aside instead of deleting it, so the plugin can start
   * with an empty state while the damaged file stays available for inspection.
   * @param {string} reason
   * @returns {string | undefined} the quarantine path
   */
  quarantine(reason) {
    if (!this.filePath) return undefined
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const target = `${this.filePath}.corrupt-${stamp}`
    try {
      renameSync(this.filePath, target)
      this.logger?.warn?.(`dsh-agent-router: quarantined corrupt ledger to ${target} (${reason})`)
      return target
    } catch (error) {
      this.logger?.warn?.(`dsh-agent-router: could not quarantine corrupt ledger: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  save() {
    if (!this.filePath) return
    let text
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      text = JSON.stringify(this.state, null, 2)
    } catch (error) {
      this.logger?.warn?.(`dsh-agent-router: could not persist ledger: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(tmp, text, 'utf8')
      // Windows briefly locks files held by antivirus/indexers; retry the
      // atomic rename before falling back to an in-place write.
      for (const delay of [0, 20, 50]) {
        if (delay > 0) sleepSync(delay)
        try {
          renameSync(tmp, this.filePath)
          return
        } catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error
        }
      }
      writeFileSync(this.filePath, text, 'utf8')
    } catch (error) {
      this.logger?.warn?.(`dsh-agent-router: could not persist ledger: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      try {
        unlinkSync(tmp)
      } catch {
        // Best-effort temp cleanup; a leftover tmp file is harmless.
      }
    }
  }

  /**
   * Check whether a route key is healthy right now.
   * @param {string} key
   * @param {number} [now]
   */
  checkHealth(key, now = Date.now()) {
    const entry = this.state.cooldowns[key]
    if (!entry) return { available: true, remainingMs: 0, failures: 0 }
    const until = Number(entry.until ?? 0)
    if (until <= now) {
      return { available: true, remainingMs: 0, failures: Number(entry.failures ?? 0) }
    }
    return {
      available: false,
      remainingMs: until - now,
      failures: Number(entry.failures ?? 1),
      reason: entry.reason || 'recent failure',
    }
  }

  /**
   * Mark a route failed and place it in bounded exponential-backoff cooldown.
   * @param {string} key
   * @param {string} reason
   * @param {number} [now]
   */
  recordFailure(key, reason, now = Date.now()) {
    const prev = this.state.cooldowns[key]
    const failures = Math.min(8, Number(prev?.failures ?? 0) + 1)
    const multiplier = Math.min(4, 2 ** (failures - 1))
    const duration = this.cooldownMs * multiplier
    this.state.cooldowns[key] = {
      failures,
      until: now + duration,
      reason: String(reason || 'failure').slice(0, 300),
      updatedAt: now,
    }
    this.save()
    return this.state.cooldowns[key]
  }

  /**
   * Clear cooldown after a successful call on a route.
   * @param {string} key
   */
  recordSuccess(key) {
    if (this.state.cooldowns[key]) {
      delete this.state.cooldowns[key]
      this.save()
    }
  }

  /**
   * Clear one or all cooldown entries.
   * @param {string} [key]
   * @returns {number}
   */
  clearCooldowns(key) {
    if (key) {
      if (!this.state.cooldowns[key]) return 0
      delete this.state.cooldowns[key]
      this.save()
      return 1
    }
    const count = Object.keys(this.state.cooldowns).length
    this.state.cooldowns = {}
    if (count > 0) this.save()
    return count
  }

  /**
   * List active (non-expired) cooldowns.
   * @param {number} [now]
   */
  activeCooldowns(now = Date.now()) {
    const out = []
    for (const [key, entry] of Object.entries(this.state.cooldowns)) {
      const remainingMs = Number(entry?.until ?? 0) - now
      if (remainingMs > 0) {
        out.push({ key, remainingMs, failures: entry.failures ?? 1, reason: entry.reason ?? '' })
      }
    }
    return out
  }

  /**
   * Insert or update a dispatch run record.
   * @param {Record<string, any>} run
   */
  upsertRun(run) {
    const idx = this.state.runs.findIndex(r => r.runId === run.runId)
    if (idx >= 0) {
      this.state.runs[idx] = { ...this.state.runs[idx], ...run, updatedAt: Date.now() }
    } else {
      this.state.runs.unshift({ ...run, createdAt: run.createdAt ?? Date.now(), updatedAt: Date.now() })
      if (this.state.runs.length > this.maxRuns) {
        this.state.runs.length = this.maxRuns
      }
    }
    this.save()
    return this.findRun(run.runId)
  }

  /**
   * Insert or update a run only while `attemptId` is still the active lease.
   * Background jobs and continuations can finish out of order; a late result
   * from a superseded attempt must not overwrite the current run state.
   * @param {Record<string, any>} run
   * @param {string} [attemptId]
   * @returns {{ applied: boolean, stale: boolean, run?: Record<string, any> }}
   */
  upsertRunIfCurrent(run, attemptId) {
    const idx = this.state.runs.findIndex(r => r.runId === run.runId)
    if (idx >= 0) {
      const current = this.state.runs[idx]
      if (current.attemptId && attemptId && current.attemptId !== attemptId) {
        return { applied: false, stale: true, run: current }
      }
    }
    const merged = attemptId ? { ...run, attemptId } : run
    return { applied: true, stale: false, run: this.upsertRun(merged) }
  }

  /**
   * Start a new lease for an existing run, invalidating late results from the
   * previous attempt.
   * @param {string} runId
   * @returns {string | undefined} the new attempt id
   */
  rotateAttempt(runId) {
    const run = this.findRun(runId)
    if (!run) return undefined
    const attemptId = randomUUID()
    this.upsertRun({ runId: run.runId, attemptId })
    return attemptId
  }

  /**
   * Lookup by runId, DSH childName, or DSH childSessionId.
   * @param {string} target
   */
  findRun(target) {
    if (!target) return undefined
    return this.state.runs.find(
      r => r.runId === target || r.childName === target || r.childId === target,
    )
  }

  /**
   * Attach quality feedback to a run.
   * @param {string} runId
   * @param {{ rating?: number, comment?: string }} feedback
   */
  addFeedback(runId, feedback = {}) {
    const run = this.findRun(runId)
    if (!run) return null
    const rating = Number(feedback.rating)
    return this.upsertRun({
      runId: run.runId,
      quality: {
        ...(Number.isFinite(rating) ? { rating } : {}),
        ...(typeof feedback.comment === 'string' && feedback.comment.trim()
          ? { comment: feedback.comment.trim().slice(0, 500) }
          : {}),
        at: Date.now(),
      },
    })
  }

  /**
   * Replace the run ledger (used by session pruning).
   * @param {Array<Record<string, any>>} runs
   */
  replaceRuns(runs) {
    this.state.runs = Array.isArray(runs) ? runs : []
    if (this.state.runs.length > this.maxRuns) this.state.runs.length = this.maxRuns
    this.save()
    return this.state.runs.length
  }

  /**
   * @param {number} [limit]
   */
  listRuns(limit = 20) {
    return this.state.runs.slice(0, Math.max(1, limit))
  }

  /**
   * Apply a runtime maxRuns change and trim the in-memory ledger when needed.
   * @param {number} value
   */
  setMaxRuns(value) {
    const next = clampInt(value ?? this.maxRuns, CONFIG_LIMITS.maxRuns)
    if (next === this.maxRuns) return
    this.maxRuns = next
    if (this.state.runs.length > next) this.state.runs.length = next
    this.save()
  }

  /**
   * Switch the ledger file at runtime, persisting current state to the new path.
   * @param {string | undefined} value
   */
  setFilePath(value) {
    const next = normalizeLedgerFile(value) || defaultLedgerPath()
    if (next === this.filePath) return
    this.filePath = next
    this.save()
  }

  /**
   * Record an execution outcome sample into EWMA latency/cost/reliability metrics.
   * @param {string} key
   * @param {{ ok: boolean, durationMs?: number, costUsd?: number|null }} sample
   */
  recordRouteMetric(key, sample) {
    if (!key) return
    const prev = this.state.routeMetrics[key] || {
      successCount: 0,
      failCount: 0,
      ewmaLatencyMs: null,
      ewmaCostUsd: null,
      recentOutcomes: [],
      updatedAt: 0,
    }
    const alpha = 0.35
    const ok = sample?.ok === true
    const dur = Number(sample?.durationMs)
    const cost = Number(sample?.costUsd)
    const recent = Array.isArray(prev.recentOutcomes) ? prev.recentOutcomes.slice(-9) : []
    recent.push(ok)

    const ewmaLatencyMs = Number.isFinite(dur) && dur > 0
      ? (prev.ewmaLatencyMs === null ? Math.round(dur) : Math.round(prev.ewmaLatencyMs * (1 - alpha) + dur * alpha))
      : prev.ewmaLatencyMs
    const ewmaCostUsd = Number.isFinite(cost) && cost >= 0
      ? (prev.ewmaCostUsd === null ? cost : Number((prev.ewmaCostUsd * (1 - alpha) + cost * alpha).toFixed(6)))
      : prev.ewmaCostUsd

    this.state.routeMetrics[key] = {
      successCount: (prev.successCount || 0) + (ok ? 1 : 0),
      failCount: (prev.failCount || 0) + (ok ? 0 : 1),
      ewmaLatencyMs,
      ewmaCostUsd,
      recentOutcomes: recent,
      updatedAt: Date.now(),
    }
    this.save()
    return this.state.routeMetrics[key]
  }

  getRouteMetrics() {
    return this.state.routeMetrics || {}
  }

  /**
   * Deterministic round-robin offset for a tier: the number of recorded runs in
   * that tier. Reading it never mutates the ledger.
   * @param {string} tier
   */
  rotationOffset(tier) {
    let count = 0
    for (const run of this.state.runs) {
      if (run?.tier === tier) count++
    }
    return count
  }

  stats() {
    const byTier = {}
    const byBackend = {}
    let total = 0
    let succeeded = 0
    let running = 0
    let failed = 0
    let escalated = 0
    for (const r of this.state.runs) {
      total++
      if (r.status === 'completed') succeeded++
      else if (r.status === 'dispatched' || r.status === 'running' || r.status === 'queued') running++
      else if (r.status === 'failed' || r.status === 'cancelled') failed++
      if (r.escalatedFrom) escalated++
      byTier[r.tier || 'unknown'] = (byTier[r.tier || 'unknown'] ?? 0) + 1
      byBackend[r.backend || 'unknown'] = (byBackend[r.backend || 'unknown'] ?? 0) + 1
    }
    return { total, succeeded, running, failed, escalated, byTier, byBackend }
  }
}

/**
 * Re-rank candidates using historical EWMA latency and recent reliability while
 * keeping user priority as the base anchor.
 */
export function rankCandidatesWithMetrics(candidates, routeMetrics = {}, { tier = 'T2', band, enabled = true } = {}) {
  if (!enabled || !Array.isArray(candidates) || candidates.length <= 1) {
    return { candidates: candidates.slice(), adjustments: [] }
  }
  const bandKey = band || (tier === 'T1' ? 'light' : (tier === 'T3' ? 'heavy' : (tier === 'T4' ? 'review' : 'standard')))
  const adjustments = []
  const scored = candidates.map((c, idx) => {
    const baseScore = (candidates.length - idx) * 10
    const m = routeMetrics[c.key]
    let delta = 0
    if (m) {
      const recent = Array.isArray(m.recentOutcomes) ? m.recentOutcomes : []
      if (recent.length >= 3) {
        const rate = recent.filter(Boolean).length / recent.length
        if (rate < 0.6) {
          delta -= 25
          adjustments.push(`${c.key}: penalized for low recent success (${Math.round(rate * 100)}%)`)
        } else if (rate >= 0.9 && recent.length >= 4) {
          delta += 6
        }
      }
      if (bandKey === 'light' && typeof m.ewmaLatencyMs === 'number') {
        if (m.ewmaLatencyMs > 45_000) {
          delta -= 15
          adjustments.push(`${c.key}: deprioritized for light tier due to high latency (${Math.round(m.ewmaLatencyMs / 1000)}s)`)
        } else if (m.ewmaLatencyMs < 8_000) {
          delta += 5
        }
      }
    }
    return { candidate: c, score: baseScore + delta, idx }
  })
  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
  return {
    candidates: scored.map(x => x.candidate),
    adjustments,
  }
}
