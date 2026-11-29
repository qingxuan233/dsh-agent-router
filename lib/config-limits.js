/**
 * Single source of truth for config field limits and integer clamping.
 * Shared by the Config schema and the runtime normalizer so the two cannot drift.
 * @module dsh-agent-router/lib/config-limits
 */

export const CONFIG_LIMITS = Object.freeze({
  maxConcurrentCli: Object.freeze({ min: 1, max: 16, default: 3 }),
  cooldownMs: Object.freeze({ min: 5000, max: 3_600_000, default: 180_000 }),
  defaultTimeoutMs: Object.freeze({ min: 10_000, max: 1_800_000, default: 300_000 }),
  maxRuns: Object.freeze({ min: 20, max: 2000, default: 200 }),
  localProviders: 20,
})

/** Supported CLI selection strategies. */
export const CLI_SELECTION_MODES = Object.freeze(['static', 'adaptive'])

/**
 * Clamp a numeric config value into the shared limits.
 * Missing, empty, or non-finite input falls back to the field default.
 * @param {unknown} value
 * @param {{ min: number, max: number, default: number }} limits
 */
export function clampInt(value, limits) {
  if (value === undefined || value === null || value === '') return limits.default
  const n = Number(value)
  if (!Number.isFinite(n)) return limits.default
  return Math.min(limits.max, Math.max(limits.min, Math.round(n)))
}

/**
 * Normalize a ledger file path; empty or non-string input means "use the default path".
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeLedgerFile(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

/**
 * Normalize a list of provider ids: trim, drop empties/duplicates, and cap length.
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeProviderIds(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || out.includes(trimmed)) continue
    out.push(trimmed)
    if (out.length >= CONFIG_LIMITS.localProviders) break
  }
  return out
}

/**
 * Normalize the CLI selection strategy; unknown values fall back to `static`.
 * @param {unknown} value
 * @returns {'static' | 'adaptive'}
 */
export function normalizeCliSelection(value) {
  return value === 'adaptive' ? 'adaptive' : 'static'
}
