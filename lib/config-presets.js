/**
 * Config presets and JSON import/export helpers.
 *
 * Presets only adjust global scalar policy; tier chains are left untouched so a
 * preset never silently rewrites routes the user explicitly configured.
 *
 * @module dsh-agent-router/lib/config-presets
 */

import { migrateConfig } from './config-normalize.js'
import { CONFIG_VERSION } from './defaults.js'

export const PRESET_NAMES = Object.freeze(['safe', 'cost', 'quality'])

const PRESETS = Object.freeze({
  safe: Object.freeze({
    preferBackend: 'dsh',
    autoEscalate: true,
    budgetGuard: true,
    peakAvoidance: false,
    adaptiveRanking: false,
    cliSelection: 'static',
    defaultBackground: false,
    allowLocalModels: false,
  }),
  cost: Object.freeze({
    preferBackend: 'cli',
    autoEscalate: true,
    budgetGuard: true,
    peakAvoidance: true,
    adaptiveRanking: true,
    cliSelection: 'adaptive',
    defaultBackground: true,
    allowLocalModels: true,
  }),
  quality: Object.freeze({
    preferBackend: 'auto',
    autoEscalate: true,
    budgetGuard: false,
    peakAvoidance: false,
    adaptiveRanking: true,
    cliSelection: 'adaptive',
    defaultBackground: false,
    allowLocalModels: false,
  }),
})

export function isPresetName(name) {
  return PRESET_NAMES.includes(name)
}

/**
 * @param {Record<string, any>} baseConfig
 * @param {string} name
 */
export function buildPresetConfig(baseConfig, name) {
  if (!isPresetName(name)) {
    throw new Error(`Unknown preset "${name}"; choose one of ${PRESET_NAMES.join(', ')}`)
  }
  const next = JSON.parse(JSON.stringify(baseConfig ?? {}))
  Object.assign(next, PRESETS[name], { configVersion: CONFIG_VERSION })
  return next
}

/**
 * @param {Record<string, any>} config
 */
export function buildExportPayload(config) {
  return {
    format: 'dsh-agent-router/config',
    configVersion: CONFIG_VERSION,
    exportedAt: new Date().toISOString(),
    config: JSON.parse(JSON.stringify(config ?? {})),
  }
}

/**
 * Accept either a full export payload or a bare config object and migrate it.
 * @param {unknown} payload
 */
export function parseImportPayload(payload) {
  const raw = payload && typeof payload === 'object' && !Array.isArray(payload) && payload.config
    ? payload.config
    : payload
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('importConfig requires a config object or an exported { config } payload')
  }
  return migrateConfig(raw)
}
