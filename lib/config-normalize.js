/**
 * Runtime config normalization shared by initial activation, UI saves, and resets.
 * Keeps defaults and clamping in one place instead of duplicating them in index.js.
 * @module dsh-agent-router/lib/config-normalize
 */

import { TIERS, mergeTierPolicies } from './classifier.js'
import { SUPPORTED_CLIS } from './cli-runners.js'
import {
  CONFIG_LIMITS,
  clampInt,
  normalizeCliSelection,
  normalizeLedgerFile,
  normalizeProviderIds,
} from './config-limits.js'
import { DEFAULT_ROUTING_CONFIG, CONFIG_VERSION } from './defaults.js'

/**
 * Migrate a persisted config object to the current schema version.
 *
 * Future fields can be upgraded here. Unknown keys are preserved so a newer
 * plugin build is never silently downgraded.
 * @param {unknown} input
 */
export function migrateConfig(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {}
  const version = Number(src.configVersion)
  if (!Number.isInteger(version) || version < 1) {
    src.configVersion = CONFIG_VERSION
    src.migratedFrom = 'legacy'
  } else if (version < CONFIG_VERSION) {
    src.configVersion = CONFIG_VERSION
    src.migratedFrom = version
  } else {
    src.configVersion = version
  }
  return src
}

/**
 * Build the effective config from raw/settings input with stable defaults.
 * @param {Record<string, unknown>} [settings]
 */
export function buildBaseConfig(settings = {}) {
  const s = settings && typeof settings === 'object' ? migrateConfig(settings) : {}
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
    allowLocalModels: typeof s.allowLocalModels === 'boolean' ? s.allowLocalModels : DEFAULT_ROUTING_CONFIG.allowLocalModels,
    localProviders: s.localProviders === undefined ? [] : normalizeProviderIds(s.localProviders),
    maxConcurrentCli: clampInt(s.maxConcurrentCli, CONFIG_LIMITS.maxConcurrentCli),
    cooldownMs: clampInt(s.cooldownMs, CONFIG_LIMITS.cooldownMs),
    defaultTimeoutMs: clampInt(s.defaultTimeoutMs, CONFIG_LIMITS.defaultTimeoutMs),
    maxRuns: clampInt(s.maxRuns, CONFIG_LIMITS.maxRuns),
    ledgerFile: normalizeLedgerFile(s.ledgerFile),
    tiers: mergeTierPolicies(s.tiers),
  }
}

/**
 * Sanitize a config candidate submitted by the Plugin Detail UI before persistence.
 * @param {unknown} input
 * @param {ReturnType<typeof buildBaseConfig>} baseConfig
 */
export function sanitizeConfigInput(input, baseConfig) {
  const src = input && typeof input === 'object' ? input : {}
  const preferBackend = typeof src.preferBackend === 'string' ? src.preferBackend : baseConfig.preferBackend
  const autoEscalate = typeof src.autoEscalate === 'boolean' ? src.autoEscalate : baseConfig.autoEscalate
  const budgetGuard = typeof src.budgetGuard === 'boolean' ? src.budgetGuard : baseConfig.budgetGuard
  const peakAvoidance = typeof src.peakAvoidance === 'boolean' ? src.peakAvoidance : baseConfig.peakAvoidance
  const adaptiveRanking = typeof src.adaptiveRanking === 'boolean' ? src.adaptiveRanking : baseConfig.adaptiveRanking
  const defaultBackground = typeof src.defaultBackground === 'boolean' ? src.defaultBackground : baseConfig.defaultBackground
  const useNativeJobs = typeof src.useNativeJobs === 'boolean' ? src.useNativeJobs : baseConfig.useNativeJobs
  const cliSelection = src.cliSelection === undefined ? baseConfig.cliSelection : normalizeCliSelection(src.cliSelection)
  const allowLocalModels = typeof src.allowLocalModels === 'boolean' ? src.allowLocalModels : baseConfig.allowLocalModels
  const localProviders = 'localProviders' in src ? normalizeProviderIds(src.localProviders) : (baseConfig.localProviders ?? [])
  const maxConcurrentCli = clampInt(src.maxConcurrentCli ?? baseConfig.maxConcurrentCli, CONFIG_LIMITS.maxConcurrentCli)
  const cooldownMs = clampInt(src.cooldownMs ?? baseConfig.cooldownMs, CONFIG_LIMITS.cooldownMs)
  const defaultTimeoutMs = clampInt(src.defaultTimeoutMs ?? baseConfig.defaultTimeoutMs, CONFIG_LIMITS.defaultTimeoutMs)
  const maxRuns = clampInt(src.maxRuns ?? baseConfig.maxRuns, CONFIG_LIMITS.maxRuns)
  const ledgerFile = 'ledgerFile' in src ? normalizeLedgerFile(src.ledgerFile) : baseConfig.ledgerFile
  const mergedTiers = mergeTierPolicies(baseConfig.tiers)
  if (src.tiers && typeof src.tiers === 'object') {
    for (const tier of TIERS) {
      const t = src.tiers[tier]
      if (!t || typeof t !== 'object') continue
      mergedTiers[tier] = {
        ...mergedTiers[tier],
        preferBackend: typeof t.preferBackend === 'string' ? t.preferBackend : mergedTiers[tier].preferBackend,
        escalateTo: t.escalateTo === null || TIERS.includes(t.escalateTo) ? t.escalateTo : mergedTiers[tier].escalateTo,
        dsh: Array.isArray(t.dsh)
          ? t.dsh.filter(x => x && typeof x.provider === 'string' && x.provider.trim() && typeof x.model === 'string' && x.model.trim())
            .map(x => ({
              provider: x.provider.trim(),
              model: x.model.trim(),
              ...(typeof x.reasoningEffort === 'string' && x.reasoningEffort.trim() ? { reasoningEffort: x.reasoningEffort.trim() } : {}),
              ...(typeof x.note === 'string' && x.note.trim() ? { note: x.note.trim() } : {}),
            }))
          : mergedTiers[tier].dsh,
        cli: Array.isArray(t.cli)
          ? t.cli.filter(x => x && SUPPORTED_CLIS.includes(x.backend))
            .map(x => ({
              backend: x.backend,
              ...(typeof x.model === 'string' && x.model.trim() ? { model: x.model.trim() } : {}),
              ...(typeof x.effort === 'string' && x.effort.trim() ? { effort: x.effort.trim() } : {}),
              ...(typeof x.note === 'string' && x.note.trim() ? { note: x.note.trim() } : {}),
            }))
          : mergedTiers[tier].cli,
      }
    }
  }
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
    allowLocalModels,
    localProviders,
    maxConcurrentCli,
    cooldownMs,
    defaultTimeoutMs,
    maxRuns,
    ledgerFile,
    tiers: mergedTiers,
  }
}
