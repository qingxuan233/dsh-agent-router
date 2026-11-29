/**
 * Local CLI candidate selection.
 *
 * `static` keeps exactly the per-tier CLI chain from config. `adaptive` keeps
 * that chain as the anchor but also appends other installed CLIs and lets the
 * historical EWMA/reliability metrics adjust the order.
 * @module dsh-agent-router/lib/router/cli-select
 */

import { SUPPORTED_CLIS } from '../cli-runners.js'
import { rankCandidatesWithMetrics, routeKey } from '../ledger.js'

/** Tier-heuristic order used when supplementing installed CLIs. */
const TIER_CLI_ORDER = Object.freeze({
  T1: ['gemini', 'claude', 'opencode', 'codex'],
  T2: ['codex', 'opencode', 'claude', 'gemini'],
  T3: ['claude', 'codex', 'gemini', 'opencode'],
  T4: ['claude', 'codex', 'gemini', 'opencode'],
})

/**
 * @param {{
 *   entries?: Array<{ backend: string, model?: string, effort?: string, note?: string }>,
 *   localClis: Record<string, { installed?: boolean, path?: string|null }>,
 *   tier: 'T1'|'T2'|'T3'|'T4',
 *   cliSelection?: 'static'|'adaptive',
 *   routeMetrics?: Record<string, any>,
 * }} options
 * @returns {{ candidates: any[], notes: string[] }}
 */
export function selectCliCandidates({
  entries = [],
  localClis = {},
  tier = 'T2',
  cliSelection = 'static',
  routeMetrics = {},
} = {}) {
  const notes = []
  const candidates = []
  const seen = new Set()

  for (const entry of entries) {
    if (!entry || !SUPPORTED_CLIS.includes(entry.backend)) continue
    const bin = localClis[entry.backend]
    if (!bin?.installed) continue
    seen.add(entry.backend)
    candidates.push({ kind: 'cli', ...entry, binPath: bin.path })
  }

  if (cliSelection !== 'adaptive') {
    return { candidates, notes }
  }

  const order = TIER_CLI_ORDER[tier] || SUPPORTED_CLIS
  for (const backend of order) {
    if (seen.has(backend)) continue
    const bin = localClis[backend]
    if (!bin?.installed) continue
    seen.add(backend)
    candidates.push({
      kind: 'cli',
      backend,
      binPath: bin.path,
      note: `Adaptive selection: installed ${backend} CLI auto-added for ${tier}`,
    })
    notes.push(`cli-adaptive: auto-added installed ${backend} CLI for ${tier}`)
  }

  if (candidates.length <= 1) {
    return { candidates, notes }
  }

  const keyed = candidates.map(candidate => ({ ...candidate, key: routeKey(candidate) }))
  const ranked = rankCandidatesWithMetrics(keyed, routeMetrics, { tier, enabled: true })
  for (const adjustment of ranked.adjustments) {
    notes.push(`cli-adaptive: ${adjustment}`)
  }
  return { candidates: ranked.candidates, notes }
}
