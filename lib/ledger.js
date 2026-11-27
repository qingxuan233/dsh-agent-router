/**
 * Persistent run ledger and circuit-breaker cooldown state.
 * Zero external dependencies; atomic file writes with graceful memory fallback.
 * @module dsh-agent-router/lib/ledger
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_COOLDOWN_MS = 180_000
export const DEFAULT_MAX_RUNS = 200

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
    this.maxRuns = Math.max(20, Number(options.maxRuns ?? DEFAULT_MAX_RUNS))
    this.cooldownMs = Math.max(1000, Number(options.cooldownMs ?? DEFAULT_COOLDOWN_MS))
    this.logger = options.logger
    this.state = { version: 1, cooldowns: {}, runs: [], config: null }
    this.load()
  }

  load() {
    if (!this.filePath) return
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        this.state = {
          version: 1,
          cooldowns: parsed.cooldowns && typeof parsed.cooldowns === 'object' ? parsed.cooldowns : {},
          runs: Array.isArray(parsed.runs) ? parsed.runs : [],
          config: parsed.config && typeof parsed.config === 'object' ? parsed.config : null,
        }
      }
    } catch {
      // Fresh state or unreadable file: start empty without failing activation.
    }
  }

  save() {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
      renameSync(tmp, this.filePath)
    } catch (error) {
      this.logger?.warn?.(`dsh-agent-router: could not persist ledger: ${error instanceof Error ? error.message : String(error)}`)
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
   * @param {number} [limit]
   */
  listRuns(limit = 20) {
    return this.state.runs.slice(0, Math.max(1, limit))
  }

  getConfig() {
    return this.state.config
  }

  setConfig(config) {
    this.state.config = config && typeof config === 'object' ? config : null
    this.save()
    return this.state.config
  }

  clearConfig() {
    this.state.config = null
    this.save()
  }

  stats() {
    const byTier = {}
    const byBackend = {}
    let total = 0
    let succeeded = 0
    let failed = 0
    let escalated = 0
    for (const r of this.state.runs) {
      total++
      if (r.status === 'completed' || r.status === 'dispatched') succeeded++
      else if (r.status === 'failed') failed++
      if (r.escalatedFrom) escalated++
      byTier[r.tier || 'unknown'] = (byTier[r.tier || 'unknown'] ?? 0) + 1
      byBackend[r.backend || 'unknown'] = (byBackend[r.backend || 'unknown'] ?? 0) + 1
    }
    return { total, succeeded, failed, escalated, byTier, byBackend }
  }
}
