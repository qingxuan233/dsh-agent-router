/**
 * Session registry derived from the run ledger.
 *
 * Keeps resume/cleanup decisions in one place instead of ad-hoc filtering in
 * tools and RPC handlers.
 *
 * @module dsh-agent-router/lib/sessions
 */

/**
 * @param {Array<Record<string, any>>} runs
 */
export function listSessions(runs = []) {
  const bySession = new Map()
  for (const run of Array.isArray(runs) ? runs : []) {
    const sessionId = run?.sessionId
    if (!sessionId) continue
    const updatedAt = Number(run.updatedAt ?? run.createdAt ?? 0)
    const prev = bySession.get(sessionId)
    if (!prev || updatedAt >= prev.updatedAt) {
      bySession.set(sessionId, {
        sessionId,
        runId: run.runId || null,
        backend: run.backend || null,
        tier: run.tier || null,
        status: run.status || 'unknown',
        updatedAt,
      })
    }
  }
  return [...bySession.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * Keep the most recent `keep` sessions (and optionally drop older runs).
 * Runs without a session id are always retained.
 *
 * @param {Array<Record<string, any>>} runs
 * @param {{ keep?: number, maxAgeMs?: number|null, now?: number }} [opts]
 */
export function pruneSessions(runs = [], { keep = 50, maxAgeMs = null, now = Date.now() } = {}) {
  const source = Array.isArray(runs) ? runs : []
  const keepCount = Math.max(1, Number(keep) || 50)
  const recent = new Set(listSessions(source).slice(0, keepCount).map(entry => entry.sessionId))
  const kept = []
  const removed = []
  for (const run of source) {
    const sessionId = run?.sessionId
    if (!sessionId) {
      kept.push(run)
      continue
    }
    const updatedAt = Number(run.updatedAt ?? run.createdAt ?? 0)
    const tooOld = maxAgeMs !== null && updatedAt > 0 && now - updatedAt > maxAgeMs
    if (recent.has(sessionId) && !tooOld) kept.push(run)
    else removed.push(run)
  }
  return { kept, removed, sessions: listSessions(kept) }
}
