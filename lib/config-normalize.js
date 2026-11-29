/**
 * Runtime config normalization shared by initial activation, UI saves, and resets.
 * Keeps defaults and clamping in one place instead of duplicating them in index.js.
 * @module dsh-agent-router/lib/config-normalize
 */

import {
  CONFIG_LIMITS,
  clampInt,
  normalizeCliSandboxArgs,
  normalizeCliSelection,
  normalizeLedgerFile,
  normalizeProviderIds,
  normalizeRankingStrategy,
} from './config-limits.js'
import { CONFIG_VERSION, DEFAULT_ROUTING_CONFIG, DEFAULT_TIER_LAYOUT, DEFAULT_TIER_POLICIES } from './defaults.js'
import { normalizeTierEntries } from './tier-presets.js'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Migrate a persisted config object to the current schema version.
 *
 * v1 → v2 moves the fixed T1-T4 map onto the configurable tier model
 * (`name`/`role`/`minScore`/`maxScore` + `tierLayout`). Unknown keys are
 * preserved so a newer plugin build is never silently downgraded.
 * @param {unknown} input
 */
export function migrateConfig(input) {
  const src = isPlainObject(input) ? { ...input } : {}
  const version = Number(src.configVersion)
  if (!Number.isInteger(version) || version < 1 || version < CONFIG_VERSION) {
    if (!Number.isInteger(version) || version < 1) {
      src.migratedFrom = 'legacy'
    } else {
      src.migratedFrom = version
    }
    src.configVersion = CONFIG_VERSION
    if (src.tierLayout !== 'custom' && src.tierLayout !== DEFAULT_TIER_LAYOUT) {
      src.tierLayout = DEFAULT_TIER_LAYOUT
    }
    src.tiers = normalizeTierEntries(src.tiers, {
      authoritative: false,
      baseTiers: DEFAULT_TIER_POLICIES,
    }).tiers
  } else {
    src.configVersion = version
    if (src.tiers !== undefined && src.tierLayout !== 'custom' && src.tierLayout !== DEFAULT_TIER_LAYOUT) {
      src.tierLayout = 'custom'
    }
  }
  return src
}

/**
 * Build the effective config from raw/settings input with stable defaults.
 * @param {Record<string, unknown>} [settings]
 */
export function buildBaseConfig(settings = {}) {
  const s = settings && typeof settings === 'object' ? migrateConfig(settings) : {}
  const tierLayout = s.tierLayout === 'custom' ? 'custom' : DEFAULT_TIER_LAYOUT
  const tiers = normalizeTierEntries(s.tiers, {
    authoritative: tierLayout === 'custom',
    baseTiers: DEFAULT_TIER_POLICIES,
  }).tiers
  return {
    configVersion: CONFIG_VERSION,
    preferBackend: typeof s.preferBackend === 'string' ? s.preferBackend : DEFAULT_ROUTING_CONFIG.preferBackend,
    autoEscalate: typeof s.autoEscalate === 'boolean' ? s.autoEscalate : DEFAULT_ROUTING_CONFIG.autoEscalate,
    budgetGuard: typeof s.budgetGuard === 'boolean' ? s.budgetGuard : DEFAULT_ROUTING_CONFIG.budgetGuard,
    peakAvoidance: typeof s.peakAvoidance === 'boolean' ? s.peakAvoidance : DEFAULT_ROUTING_CONFIG.peakAvoidance,
    adaptiveRanking: typeof s.adaptiveRanking === 'boolean' ? s.adaptiveRanking : DEFAULT_ROUTING_CONFIG.adaptiveRanking,
    defaultBackground: typeof s.defaultBackground === 'boolean' ? s.defaultBackground : DEFAULT_ROUTING_CONFIG.defaultBackground,
    useNativeJobs: typeof s.useNativeJobs === 'boolean' ? s.useNativeJobs : DEFAULT_ROUTING_CONFIG.useNativeJobs,
    cliSelection: s.cliSelection === undefined ? DEFAULT_ROUTING_CONFIG.cliSelection : normalizeCliSelection(s.cliSelection),
    rankingStrategy: s.rankingStrategy === undefined ? DEFAULT_ROUTING_CONFIG.rankingStrategy : normalizeRankingStrategy(s.rankingStrategy),
    cliSandboxArgs: s.cliSandboxArgs === undefined ? {} : normalizeCliSandboxArgs(s.cliSandboxArgs),
    allowLocalModels: typeof s.allowLocalModels === 'boolean' ? s.allowLocalModels : DEFAULT_ROUTING_CONFIG.allowLocalModels,
    localProviders: s.localProviders === undefined ? [] : normalizeProviderIds(s.localProviders),
    maxConcurrentCli: clampInt(s.maxConcurrentCli, CONFIG_LIMITS.maxConcurrentCli),
    cooldownMs: clampInt(s.cooldownMs, CONFIG_LIMITS.cooldownMs),
    defaultTimeoutMs: clampInt(s.defaultTimeoutMs, CONFIG_LIMITS.defaultTimeoutMs),
    maxRuns: clampInt(s.maxRuns, CONFIG_LIMITS.maxRuns),
    ledgerFile: normalizeLedgerFile(s.ledgerFile),
    tierLayout,
    tiers,
  }
}

/**
 * Sanitize a config candidate submitted by the Plugin Detail UI before persistence.
 * Never throws: invalid tier input falls back to the current base config.
 * @param {unknown} input
 * @param {ReturnType<typeof buildBaseConfig>} baseConfig
 */
export function sanitizeConfigInput(input, baseConfig) {
  const rawInput = isPlainObject(input) ? input : {}
  const hasTiers = Object.prototype.hasOwnProperty.call(rawInput, 'tiers')
  const hasLayout = Object.prototype.hasOwnProperty.call(rawInput, 'tierLayout')
  const src = migrateConfig(rawInput)

  const preferBackend = typeof src.preferBackend === 'string' ? src.preferBackend : baseConfig.preferBackend
  const autoEscalate = typeof src.autoEscalate === 'boolean' ? src.autoEscalate : baseConfig.autoEscalate
  const budgetGuard = typeof src.budgetGuard === 'boolean' ? src.budgetGuard : baseConfig.budgetGuard
  const peakAvoidance = typeof src.peakAvoidance === 'boolean' ? src.peakAvoidance : baseConfig.peakAvoidance
  const adaptiveRanking = typeof src.adaptiveRanking === 'boolean' ? src.adaptiveRanking : baseConfig.adaptiveRanking
  const defaultBackground = typeof src.defaultBackground === 'boolean' ? src.defaultBackground : baseConfig.defaultBackground
  const useNativeJobs = typeof src.useNativeJobs === 'boolean' ? src.useNativeJobs : baseConfig.useNativeJobs
  const cliSelection = src.cliSelection === undefined ? baseConfig.cliSelection : normalizeCliSelection(src.cliSelection)
  const rankingStrategy = src.rankingStrategy === undefined ? baseConfig.rankingStrategy : normalizeRankingStrategy(src.rankingStrategy)
  const cliSandboxArgs = 'cliSandboxArgs' in src ? normalizeCliSandboxArgs(src.cliSandboxArgs) : (baseConfig.cliSandboxArgs ?? {})
  const allowLocalModels = typeof src.allowLocalModels === 'boolean' ? src.allowLocalModels : baseConfig.allowLocalModels
  const localProviders = 'localProviders' in src ? normalizeProviderIds(src.localProviders) : (baseConfig.localProviders ?? [])
  const maxConcurrentCli = clampInt(src.maxConcurrentCli ?? baseConfig.maxConcurrentCli, CONFIG_LIMITS.maxConcurrentCli)
  const cooldownMs = clampInt(src.cooldownMs ?? baseConfig.cooldownMs, CONFIG_LIMITS.cooldownMs)
  const defaultTimeoutMs = clampInt(src.defaultTimeoutMs ?? baseConfig.defaultTimeoutMs, CONFIG_LIMITS.defaultTimeoutMs)
  const maxRuns = clampInt(src.maxRuns ?? baseConfig.maxRuns, CONFIG_LIMITS.maxRuns)
  const ledgerFile = 'ledgerFile' in src ? normalizeLedgerFile(src.ledgerFile) : baseConfig.ledgerFile

  const baseLayout = baseConfig.tierLayout === 'custom' ? 'custom' : DEFAULT_TIER_LAYOUT
  const tierLayout = hasLayout && (src.tierLayout === 'custom' || src.tierLayout === DEFAULT_TIER_LAYOUT)
    ? src.tierLayout
    : baseLayout
  const invalidTiers = hasTiers && !isPlainObject(rawInput.tiers)
  const rawTiers = hasTiers && !invalidTiers ? src.tiers : baseConfig.tiers
  const normalized = normalizeTierEntries(rawTiers, {
    authoritative: tierLayout === 'custom' && !invalidTiers,
    baseTiers: baseConfig.tiers || DEFAULT_TIER_POLICIES,
  })

  return {
    configVersion: CONFIG_VERSION,
    preferBackend,
    autoEscalate,
    budgetGuard,
    peakAvoidance,
    adaptiveRanking,
    defaultBackground,
    useNativeJobs,
    cliSelection,
    rankingStrategy,
    cliSandboxArgs,
    allowLocalModels,
    localProviders,
    maxConcurrentCli,
    cooldownMs,
    defaultTimeoutMs,
    maxRuns,
    ledgerFile,
    tierLayout: invalidTiers ? DEFAULT_TIER_LAYOUT : tierLayout,
    tiers: normalized.tiers,
  }
}
