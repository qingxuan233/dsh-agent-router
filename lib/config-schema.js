/**
 * Zero-dependency Schemastery + Standard Schema v1 compatible Config definition
 * for `dsh-agent-router`.
 *
 * Allows DSH's `Config.listConfigs` (`status: "schema"`), `configEditor.edit()`,
 * and Cordis `Entry._commitVolatile()` hot config updates to work without adding
 * any external npm runtime dependency.
 *
 * @module dsh-agent-router/lib/config-schema
 */

import { CLI_SELECTION_MODES, CONFIG_LIMITS, RANKING_STRATEGIES, normalizeCliSandboxArgs, normalizeProviderIds } from './config-limits.js'
import { CONFIG_VERSION, DEFAULT_ROUTING_CONFIG, DEFAULT_TIER_LAYOUT, DEFAULT_TIER_POLICIES } from './defaults.js'
import { normalizeToolPolicy } from './tool-policies.js'
import {
  PREFER_BACKENDS,
  normalizeTierEntries,
  validateTierEntries,
} from './tier-presets.js'

const SCHEMASTERY_SYM = Symbol.for('schemastery')
const VOLATILE_WRITE_SYM = Symbol.for('cosmokit.volatile.write')

export class VolatileRef {
  #value
  #listeners = new Set()

  constructor(initial) {
    this.#value = initial
  }

  get() {
    return this.#value
  }

  [VOLATILE_WRITE_SYM](next) {
    this.#value = next
    for (const fn of this.#listeners) {
      try {
        fn(next)
      } catch {
        // Listener errors should not abort Cordis volatile update
      }
    }
  }

  subscribe(fn) {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }
}

export function isVolatileRef(value) {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE_SYM in value && typeof value.get === 'function'
}

export function readConfigValue(value, fallback = undefined) {
  if (isVolatileRef(value)) return value.get()
  return value === undefined ? fallback : value
}

export function unwrapConfigObject(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    out[k] = readConfigValue(v)
  }
  return out
}

function attachMetaMethods(node) {
  node[SCHEMASTERY_SYM] = true
  node.default = (val) => {
    node.meta = { ...node.meta, default: val }
    return node
  }
  node.description = (text) => {
    node.meta = { ...node.meta, description: text }
    return node
  }
  node.volatile = () => {
    node.meta = { ...node.meta, volatile: true }
    return node
  }
  node.required = () => {
    node.meta = { ...node.meta, required: true }
    return node
  }
  node.min = (n) => {
    node.meta = { ...node.meta, min: n }
    return node
  }
  node.max = (n) => {
    node.meta = { ...node.meta, max: n }
    return node
  }
  node.step = (n) => {
    node.meta = { ...node.meta, step: n }
    return node
  }
  node.toJSON = () => {
    const out = { type: node.type, meta: { ...node.meta } }
    if (node.value !== undefined) out.value = node.value
    if (node.inner) out.inner = node.inner.toJSON()
    if (node.list) out.list = node.list.map(x => x.toJSON())
    if (node.dict) {
      out.dict = Object.fromEntries(
        Object.entries(node.dict).map(([k, v]) => [k, v.toJSON()]),
      )
    }
    return out
  }
  return node
}

const s = {
  boolean: () => attachMetaMethods({ type: 'boolean', meta: {} }),
  string: () => attachMetaMethods({ type: 'string', meta: {} }),
  number: () => attachMetaMethods({ type: 'number', meta: {} }),
  const: (value) => attachMetaMethods({ type: 'const', value, meta: {} }),
  union: (list) => attachMetaMethods({ type: 'union', list, meta: {} }),
  array: (inner) => attachMetaMethods({ type: 'array', inner, meta: {} }),
  object: (dict) => attachMetaMethods({ type: 'object', dict, meta: {} }),
}

const BACKENDS = PREFER_BACKENDS

const tiersSchema = s.object({})
  .description('Configurable difficulty tiers keyed by id. Each entry holds name, description, role, score range, routing chains, and escalation target.')

const rootSchema = s.object({
  configVersion: s.number()
    .step(1).min(1)
    .default(CONFIG_VERSION)
    .volatile()
    .description('Persisted routing config schema version used for migrations.'),
  preferBackend: s.union(BACKENDS.map(b => s.const(b)))
    .default(DEFAULT_ROUTING_CONFIG.preferBackend)
    .volatile()
    .description('Default execution backend preference across tiers.'),
  autoEscalate: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.autoEscalate)
    .volatile()
    .description('Automatically escalate to the next tier when all candidates fail.'),
  budgetGuard: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.budgetGuard)
    .volatile()
    .description('Prefer low-cost or local CLI routes when dsh-cost-meter reports budget near/at limit.'),
  peakAvoidance: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.peakAvoidance)
    .volatile()
    .description('Deprioritize DeepSeek-family routes during 2x peak pricing windows.'),
  adaptiveRanking: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.adaptiveRanking)
    .volatile()
    .description('Adjust candidate ordering dynamically using EWMA latency and recent success rates.'),
  defaultBackground: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.defaultBackground)
    .volatile()
    .description('Run CLI dispatches asynchronously in the background queue by default.'),
  useNativeJobs: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.useNativeJobs)
    .volatile()
    .description('Use the DSH native job registry (ctx.jobs) for background CLI runs when available; falls back to the built-in queue otherwise.'),
  cliSelection: s.union(CLI_SELECTION_MODES.map(m => s.const(m)))
    .default(DEFAULT_ROUTING_CONFIG.cliSelection)
    .volatile()
    .description('CLI candidate selection: static keeps the configured tier order, adaptive also adds installed CLIs and re-ranks by recent metrics.'),
  rankingStrategy: s.union(RANKING_STRATEGIES.map(m => s.const(m)))
    .default(DEFAULT_ROUTING_CONFIG.rankingStrategy)
    .volatile()
    .description('DSH candidate ordering: healthy (EWMA health), usage-lowest (least historical usage first), or round-robin (rotates each dispatch). Explicit CLI chains always keep their order.'),
  cliSandboxArgs: s.object({})
    .volatile()
    .description('Optional per-CLI, per-platform extra argv for sandbox flags, for example { codex: { win32: ["--sandbox", "workspace-write"] } }. Applied only to the named backend and current platform.'),
  allowLocalModels: s.boolean()
    .default(DEFAULT_ROUTING_CONFIG.allowLocalModels)
    .volatile()
    .description('Opt in to local/self-hosted DSH providers (Ollama, LM Studio, vLLM, …) as routing candidates. Disabled by default.'),
  localProviders: s.array(s.string().min(1))
    .default([])
    .volatile()
    .description('Explicit provider ids treated as local models; empty means auto-detect by provider id/name/baseURL.'),
  maxConcurrentCli: s.number()
    .step(1).min(CONFIG_LIMITS.maxConcurrentCli.min).max(CONFIG_LIMITS.maxConcurrentCli.max)
    .default(CONFIG_LIMITS.maxConcurrentCli.default)
    .volatile()
    .description('Maximum concurrent background CLI tasks.'),
  cooldownMs: s.number()
    .step(1).min(CONFIG_LIMITS.cooldownMs.min).max(CONFIG_LIMITS.cooldownMs.max)
    .default(CONFIG_LIMITS.cooldownMs.default)
    .volatile()
    .description('Base circuit-breaker cooldown duration in milliseconds after a route failure.'),
  defaultTimeoutMs: s.number()
    .step(1).min(CONFIG_LIMITS.defaultTimeoutMs.min).max(CONFIG_LIMITS.defaultTimeoutMs.max)
    .default(CONFIG_LIMITS.defaultTimeoutMs.default)
    .volatile()
    .description('Default CLI execution timeout in milliseconds.'),
  maxRuns: s.number()
    .step(1).min(CONFIG_LIMITS.maxRuns.min).max(CONFIG_LIMITS.maxRuns.max)
    .default(CONFIG_LIMITS.maxRuns.default)
    .volatile()
    .description('Maximum recent run records retained in the persistent ledger.'),
  ledgerFile: s.string()
    .volatile()
    .description('Optional custom path for the persistent routing ledger JSON file.'),
  tierLayout: s.union([s.const('default'), s.const('custom')])
    .default(DEFAULT_TIER_LAYOUT)
    .volatile()
    .description('Whether tiers merge over the built-in four-tier layout (default) or are authoritative (custom).'),
  tiers: tiersSchema
    .volatile()
    .description('Configurable difficulty tiers keyed by id (T1-T4 by default).'),
})

export function validateRouterConfig(input) {
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
    return { issues: [{ message: 'dsh-agent-router config must be a plain object' }] }
  }
  const src = input ?? {}
  const issues = []

  let configVersion = CONFIG_VERSION
  if (src.configVersion !== undefined) {
    if (!Number.isInteger(src.configVersion) || src.configVersion < 1) {
      issues.push({ message: 'configVersion must be a positive integer' })
    } else if (src.configVersion > CONFIG_VERSION) {
      issues.push({ message: `configVersion ${src.configVersion} is newer than supported ${CONFIG_VERSION}; upgrade the plugin` })
    } else {
      configVersion = src.configVersion
    }
  }

  const preferBackend = src.preferBackend === undefined ? DEFAULT_ROUTING_CONFIG.preferBackend : src.preferBackend
  if (!BACKENDS.includes(preferBackend)) {
    issues.push({ message: `preferBackend must be one of ${BACKENDS.join(', ')}` })
  }

  const checkBool = (key, def) => {
    const v = src[key]
    if (v === undefined) return def
    if (typeof v !== 'boolean') {
      issues.push({ message: `${key} must be a boolean` })
      return def
    }
    return v
  }
  const checkInt = (key, def, min, max) => {
    const v = src[key]
    if (v === undefined) return def
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      issues.push({ message: `${key} must be an integer between ${min} and ${max}` })
      return def
    }
    return v
  }

  const autoEscalate = checkBool('autoEscalate', DEFAULT_ROUTING_CONFIG.autoEscalate)
  const budgetGuard = checkBool('budgetGuard', DEFAULT_ROUTING_CONFIG.budgetGuard)
  const peakAvoidance = checkBool('peakAvoidance', DEFAULT_ROUTING_CONFIG.peakAvoidance)
  const adaptiveRanking = checkBool('adaptiveRanking', DEFAULT_ROUTING_CONFIG.adaptiveRanking)
  const defaultBackground = checkBool('defaultBackground', DEFAULT_ROUTING_CONFIG.defaultBackground)
  const useNativeJobs = checkBool('useNativeJobs', DEFAULT_ROUTING_CONFIG.useNativeJobs)
  const allowLocalModels = checkBool('allowLocalModels', DEFAULT_ROUTING_CONFIG.allowLocalModels)

  let cliSelection = DEFAULT_ROUTING_CONFIG.cliSelection
  if (src.cliSelection !== undefined) {
    if (!CLI_SELECTION_MODES.includes(src.cliSelection)) {
      issues.push({ message: `cliSelection must be one of ${CLI_SELECTION_MODES.join(', ')}` })
    } else {
      cliSelection = src.cliSelection
    }
  }

  let rankingStrategy = DEFAULT_ROUTING_CONFIG.rankingStrategy
  if (src.rankingStrategy !== undefined) {
    if (!RANKING_STRATEGIES.includes(src.rankingStrategy)) {
      issues.push({ message: `rankingStrategy must be one of ${RANKING_STRATEGIES.join(', ')}` })
    } else {
      rankingStrategy = src.rankingStrategy
    }
  }

  let cliSandboxArgs = {}
  if (src.cliSandboxArgs !== undefined) {
    if (!src.cliSandboxArgs || typeof src.cliSandboxArgs !== 'object' || Array.isArray(src.cliSandboxArgs)) {
      issues.push({ message: 'cliSandboxArgs must be an object keyed by CLI backend' })
    } else {
      cliSandboxArgs = normalizeCliSandboxArgs(src.cliSandboxArgs)
    }
  }

  let localProviders = []
  if (src.localProviders !== undefined) {
    if (!Array.isArray(src.localProviders)) {
      issues.push({ message: 'localProviders must be an array of provider ids' })
    } else if (src.localProviders.some(v => typeof v !== 'string' || !v.trim())) {
      issues.push({ message: 'localProviders entries must be non-empty strings' })
    } else {
      localProviders = normalizeProviderIds(src.localProviders)
    }
  }
  const maxConcurrentCli = checkInt('maxConcurrentCli', CONFIG_LIMITS.maxConcurrentCli.default, CONFIG_LIMITS.maxConcurrentCli.min, CONFIG_LIMITS.maxConcurrentCli.max)
  const cooldownMs = checkInt('cooldownMs', CONFIG_LIMITS.cooldownMs.default, CONFIG_LIMITS.cooldownMs.min, CONFIG_LIMITS.cooldownMs.max)
  const defaultTimeoutMs = checkInt('defaultTimeoutMs', CONFIG_LIMITS.defaultTimeoutMs.default, CONFIG_LIMITS.defaultTimeoutMs.min, CONFIG_LIMITS.defaultTimeoutMs.max)
  const maxRuns = checkInt('maxRuns', CONFIG_LIMITS.maxRuns.default, CONFIG_LIMITS.maxRuns.min, CONFIG_LIMITS.maxRuns.max)

  let ledgerFile
  if (src.ledgerFile !== undefined) {
    if (typeof src.ledgerFile !== 'string') issues.push({ message: 'ledgerFile must be a string' })
    else ledgerFile = src.ledgerFile
  }

  let tierLayout = DEFAULT_TIER_LAYOUT
  if (src.tierLayout !== undefined) {
    if (src.tierLayout !== 'custom' && src.tierLayout !== DEFAULT_TIER_LAYOUT) {
      issues.push({ message: 'tierLayout 只能是 default 或 custom' })
    } else {
      tierLayout = src.tierLayout
    }
  } else if (src.tiers !== undefined && Number(src.configVersion) >= CONFIG_VERSION) {
    tierLayout = 'custom'
  }

  let tiers = {}
  if (src.tiers !== undefined && (!src.tiers || typeof src.tiers !== 'object' || Array.isArray(src.tiers))) {
    issues.push({ message: 'tiers 必须是对象（键为档位 id）' })
  } else {
    const normalized = normalizeTierEntries(src.tiers, {
      authoritative: tierLayout === 'custom',
      baseTiers: DEFAULT_TIER_POLICIES,
    })
    for (const message of [...normalized.issues, ...validateTierEntries(normalized.tiers)]) {
      issues.push({ message })
    }
    if (src.tiers && typeof src.tiers === 'object' && !Array.isArray(src.tiers)) {
      for (const [id, entry] of Object.entries(src.tiers)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        if (!Object.hasOwn(entry, 'toolPolicies')) continue
        if (!normalizeToolPolicy(entry.toolPolicies)) {
          issues.push({ message: `tiers.${id}.toolPolicies must contain non-empty allow/deny string arrays` })
        }
      }
    }
    tiers = normalized.tiers
  }

  if (issues.length > 0) return { issues }

  return {
    value: {
      configVersion: new VolatileRef(configVersion),
      preferBackend: new VolatileRef(preferBackend),
      autoEscalate: new VolatileRef(autoEscalate),
      budgetGuard: new VolatileRef(budgetGuard),
      peakAvoidance: new VolatileRef(peakAvoidance),
      adaptiveRanking: new VolatileRef(adaptiveRanking),
      defaultBackground: new VolatileRef(defaultBackground),
      useNativeJobs: new VolatileRef(useNativeJobs),
      cliSelection: new VolatileRef(cliSelection),
      rankingStrategy: new VolatileRef(rankingStrategy),
      cliSandboxArgs: new VolatileRef(cliSandboxArgs),
      allowLocalModels: new VolatileRef(allowLocalModels),
      localProviders: new VolatileRef(localProviders),
      maxConcurrentCli: new VolatileRef(maxConcurrentCli),
      cooldownMs: new VolatileRef(cooldownMs),
      defaultTimeoutMs: new VolatileRef(defaultTimeoutMs),
      maxRuns: new VolatileRef(maxRuns),
      ledgerFile: new VolatileRef(ledgerFile),
      tierLayout: new VolatileRef(tierLayout),
      tiers: new VolatileRef(tiers),
    },
  }
}

export const Config = Object.assign(rootSchema, {
  '~standard': {
    version: 1,
    vendor: 'dsh-agent-router',
    validate: validateRouterConfig,
  },
})

export default Config
