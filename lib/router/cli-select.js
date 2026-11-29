/**
 * Local CLI candidate selection.
 *
 * `static` keeps exactly the per-tier CLI chain from config. `adaptive` keeps
 * that chain as the authoritative top-down order and appends other installed
 * CLIs; only the appended block is re-ranked with historical metrics.
 * @module dsh-agent-router/lib/router/cli-select
 */

import { SUPPORTED_CLIS } from '../cli-runners.js'
import { rankCandidatesWithMetrics, routeKey } from '../ledger.js'

/** Tier-heuristic order used when supplementing installed CLIs. */
const TIER_CLI_ORDER = Object.freeze({
  T1: ['gemini', 'antigravity', 'claude', 'opencode', 'codex'],
  T2: ['codex', 'antigravity', 'opencode', 'claude', 'gemini'],
  T3: ['claude', 'antigravity', 'codex', 'gemini', 'opencode'],
  T4: ['claude', 'antigravity', 'codex', 'gemini', 'opencode'],
})

const BAND_TO_TIER = Object.freeze({ light: 'T1', standard: 'T2', heavy: 'T3', review: 'T4' })

/**
 * @param {{
 *   entries?: Array<{ backend: string, model?: string, effort?: string, note?: string }>,
 *   localClis: Record<string, { installed?: boolean, path?: string|null }>,
 *   tier: string,
 *   band?: 'light'|'standard'|'heavy'|'review',
 *   cliSelection?: 'static'|'adaptive',
 *   routeMetrics?: Record<string, any>,
 * }} options
 * @returns {{ candidates: any[], notes: string[] }}
 */
export function selectCliCandidates({
  entries = [],
  localClis = {},
  tier = 'T2',
  band,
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

  const order = TIER_CLI_ORDER[BAND_TO_TIER[band] || tier] || SUPPORTED_CLIS
  const supplemental = []
  for (const backend of order) {
    if (seen.has(backend)) continue
    const bin = localClis[backend]
    if (!bin?.installed) continue
    seen.add(backend)
    supplemental.push({
      kind: 'cli',
      backend,
      binPath: bin.path,
      note: `Adaptive selection: installed ${backend} CLI auto-added for ${tier}`,
    })
    notes.push(`cli-adaptive: auto-added installed ${backend} CLI for ${tier}`)
  }

  if (supplemental.length === 0) {
    return { candidates, notes }
  }

  const keyed = supplemental.map(candidate => ({ ...candidate, key: routeKey(candidate) }))
  const ranked = rankCandidatesWithMetrics(keyed, routeMetrics, { tier, band, enabled: true })
  for (const adjustment of ranked.adjustments) {
    notes.push(`cli-adaptive: ${adjustment}`)
  }
  return { candidates: [...candidates, ...ranked.candidates], notes }
}
