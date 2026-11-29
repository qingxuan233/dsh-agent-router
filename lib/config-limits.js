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

/** Candidate ordering strategies for DSH routes. */
export const RANKING_STRATEGIES = Object.freeze(['healthy', 'usage-lowest', 'round-robin'])

/** Platforms accepted by `cliSandboxArgs`. */
export const CLI_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux'])

/** Bounds for user-supplied per-platform CLI arguments. */
export const CLI_SANDBOX_LIMITS = Object.freeze({ maxArgs: 8, maxArgLength: 200 })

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

/**
 * Normalize the DSH candidate ranking strategy; unknown values fall back to
 * the historical health/EWMA ordering.
 * @param {unknown} value
 * @returns {'healthy' | 'usage-lowest' | 'round-robin'}
 */
export function normalizeRankingStrategy(value) {
  return RANKING_STRATEGIES.includes(value) ? value : 'healthy'
}

/**
 * Normalize per-CLI, per-platform extra argv used to pass sandbox flags.
 * Unsafe keys are dropped and strings are trimmed and bounded.
 * @param {unknown} value
 * @returns {Record<string, Record<string, string[]>>}
 */
export function normalizeCliSandboxArgs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const [backend, byPlatform] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(backend) || !byPlatform || typeof byPlatform !== 'object' || Array.isArray(byPlatform)) continue
    const platforms = {}
    for (const [platform, args] of Object.entries(byPlatform)) {
      if (UNSAFE_KEYS.has(platform) || !CLI_PLATFORMS.includes(platform) || !Array.isArray(args)) continue
      const cleaned = args
        .filter((arg) => typeof arg === 'string')
        .map((arg) => arg.trim())
        .filter(Boolean)
        .slice(0, CLI_SANDBOX_LIMITS.maxArgs)
        .map((arg) => arg.slice(0, CLI_SANDBOX_LIMITS.maxArgLength))
      if (cleaned.length > 0) platforms[platform] = cleaned
    }
    if (Object.keys(platforms).length > 0) out[backend] = platforms
  }
  return out
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
