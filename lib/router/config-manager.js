/**
 * Effective-config resolution and persistence (Profile editor first, legacy
 * ledger override second, built-in defaults last).
 * @module dsh-agent-router/lib/router/config-manager
 */

import { unwrapConfigObject } from '../config-schema.js'
import { buildBaseConfig, sanitizeConfigInput } from '../config-normalize.js'
import { CONFIG_VERSION } from '../defaults.js'
import { normalizeTierEntries, validateTierEntries } from '../tier-presets.js'

/**
 * @param {{
 *   ctx: any,
 *   store: import('../ledger.js').RouterStore,
 *   queue: import('../job-runner.js').RouterJobRunner,
 *   legacyConfig: import('../legacy-config.js').LegacyConfigStore,
 *   baseConfig: Record<string, any>,
 *   raw: any,
 * }} deps
 */
export function createConfigManager({ ctx, store, queue, legacyConfig, baseConfig, raw }) {
  const canUseProfileEditor = () => {
    const entry = ctx.fiber?.entry
    const editor = ctx.get?.('configEditor')
    if (!entry || !editor || typeof editor.edit !== 'function') return null
    try {
      const entries = typeof editor.entries === 'function' ? editor.entries() : [entry]
      if (Array.isArray(entries) && !entries.includes(entry)) return null
    } catch {}
    return { entry, editor }
  }

  const hasProfileOverride = () => {
    const ed = canUseProfileEditor()
    if (!ed) return false
    try {
      const cfg = ed.entry.options?.config
      return Boolean(cfg && typeof cfg === 'object' && Object.keys(cfg).length > 0)
    } catch {
      return false
    }
  }

  const getConfigSource = () => {
    if (hasProfileOverride()) return 'profile-patch'
    if (legacyConfig.getConfig() !== null) return 'legacy-state'
    return 'default'
  }

  const currentConfig = () => {
    const uiOverride = legacyConfig.getConfig()
    const resolved = uiOverride ? sanitizeConfigInput(uiOverride, baseConfig) : baseConfig
    store.cooldownMs = resolved.cooldownMs
    store.setMaxRuns(resolved.maxRuns)
    store.setFilePath(resolved.ledgerFile)
    queue.setMaxConcurrent(resolved.maxConcurrentCli)
    queue.setUseNativeJobs(resolved.useNativeJobs)
    return resolved
  }

  const saveRouterConfig = async (candidate) => {
    const src = candidate && typeof candidate === 'object' ? candidate : {}
    const candidateLayout = src.tierLayout === 'custom'
      || (src.tierLayout === undefined && src.tiers !== undefined && Number(src.configVersion) >= CONFIG_VERSION)
    const checkedTiers = normalizeTierEntries(src.tiers, {
      authoritative: candidateLayout,
      baseTiers: baseConfig.tiers,
    })
    const tierProblems = [...checkedTiers.issues, ...validateTierEntries(checkedTiers.tiers)]
    if (tierProblems.length > 0) {
      throw new Error(`配置无效：${tierProblems.join('；')}`)
    }
    const next = sanitizeConfigInput(candidate, baseConfig)
    // Drop absent optional keys: the YAML patch writer omits `undefined`, and
    // configEditor compares the written row with this object by deep equality.
    for (const key of Object.keys(next)) {
      if (next[key] === undefined) delete next[key]
    }
    const ed = canUseProfileEditor()
    if (ed) {
      await ed.editor.edit(ed.entry, () => next)
      // Keep store override clear so profile cordis.patch.yml is the single source of truth
      if (legacyConfig.getConfig() !== null) legacyConfig.clearConfig()
      Object.assign(baseConfig, next)
    } else {
      legacyConfig.setConfig(next)
    }
    store.cooldownMs = next.cooldownMs
    store.setMaxRuns(next.maxRuns)
    store.setFilePath(next.ledgerFile)
    queue.setMaxConcurrent(next.maxConcurrentCli)
    queue.setUseNativeJobs(next.useNativeJobs)
    return { ok: true, config: next, configSource: getConfigSource(), warnings: checkedTiers.warnings }
  }

  const resetRouterConfig = async () => {
    const ed = canUseProfileEditor()
    if (ed) {
      await ed.editor.edit(ed.entry, () => ({}))
    }
    legacyConfig.clearConfig()
    const freshDefaults = buildBaseConfig(unwrapConfigObject(raw))
    Object.assign(baseConfig, freshDefaults)
    store.cooldownMs = freshDefaults.cooldownMs
    store.setMaxRuns(freshDefaults.maxRuns)
    store.setFilePath(freshDefaults.ledgerFile)
    queue.setMaxConcurrent(freshDefaults.maxConcurrentCli)
    queue.setUseNativeJobs(freshDefaults.useNativeJobs)
    const config = currentConfig()
    return { ok: true, config, configSource: getConfigSource() }
  }

  return {
    canUseProfileEditor,
    hasProfileOverride,
    getConfigSource,
    currentConfig,
    saveRouterConfig,
    resetRouterConfig,
  }
}
