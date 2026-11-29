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

import { CLI_SELECTION_MODES, CONFIG_LIMITS, normalizeProviderIds } from './config-limits.js'
import { CONFIG_VERSION, DEFAULT_ROUTING_CONFIG, DEFAULT_TIER_POLICIES } from './defaults.js'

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

const BACKENDS = ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity']
const CLI_BACKENDS = ['claude', 'codex', 'gemini', 'opencode', 'antigravity']
const TIER_NAMES = ['T1', 'T2', 'T3', 'T4']

const dshRouteSchema = s.object({
  provider: s.string().min(1).required().description('Registered DSH LLM provider id.'),
  model: s.string().min(1).required().description('Model id within the provider.'),
  reasoningEffort: s.string().min(1).description('Optional reasoning effort id.'),
  note: s.string().description('Optional human note.'),
})

const cliRouteSchema = s.object({
  backend: s.union(CLI_BACKENDS.map(b => s.const(b))).required().description('Local CLI backend.'),
  model: s.string().min(1).description('Optional model override.'),
  effort: s.string().min(1).description('Optional reasoning/effort override.'),
  note: s.string().description('Optional human note.'),
})

/** Plain, mutable clone of a tier's built-in policy for schema defaults. */
function tierDefault(tierName) {
  const policy = DEFAULT_TIER_POLICIES[tierName]
  return {
    preferBackend: policy.preferBackend,
    escalateTo: policy.escalateTo,
    dsh: policy.dsh.map(route => ({ ...route })),
    cli: policy.cli.map(route => ({ ...route })),
  }
}

function tierOverrideSchema(tierName) {
  return s.object({
    preferBackend: s.union(BACKENDS.map(b => s.const(b))).description('Per-tier execution backend preference.'),
    escalateTo: s.union([
      ...TIER_NAMES.map(t => s.const(t)),
      s.const(null),
    ]).description('Next tier to escalate to when all candidates in this tier fail.'),
    dsh: s.array(dshRouteSchema).description('Ordered DSH native model candidates for this tier.'),
    cli: s.array(cliRouteSchema).description('Ordered local CLI candidates for this tier.'),
  })
    .default(tierDefault(tierName))
    .description(`${tierName} routing policy.`)
}

const tiersObjectSchema = s.object({
  T1: tierOverrideSchema('T1').description('T1 Light / Reconnaissance routing policy.'),
  T2: tierOverrideSchema('T2').description('T2 Standard / Execution routing policy.'),
  T3: tierOverrideSchema('T3').description('T3 Hard / Architecture & Deep Debug routing policy.'),
  T4: tierOverrideSchema('T4').description('T4 Review / Cross-Model Audit routing policy.'),
})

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
  tiers: tiersObjectSchema
    .volatile()
    .description('Per-tier (T1-T4) routing chain and escalation overrides.'),
})

function validateTierEntry(tierName, raw, issues) {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    issues.push({ message: `tiers.${tierName} must be an object` })
    return undefined
  }
  const out = {}
  if (raw.preferBackend !== undefined) {
    if (!BACKENDS.includes(raw.preferBackend)) {
      issues.push({ message: `tiers.${tierName}.preferBackend must be one of ${BACKENDS.join(', ')}` })
    } else {
      out.preferBackend = raw.preferBackend
    }
  }
  if (raw.escalateTo !== undefined) {
    if (raw.escalateTo !== null && !TIER_NAMES.includes(raw.escalateTo)) {
      issues.push({ message: `tiers.${tierName}.escalateTo must be T1-T4 or null` })
    } else {
      out.escalateTo = raw.escalateTo
    }
  }
  if (raw.dsh !== undefined) {
    if (!Array.isArray(raw.dsh)) {
      issues.push({ message: `tiers.${tierName}.dsh must be an array` })
    } else {
      out.dsh = raw.dsh.map((item, idx) => {
        if (!item || typeof item !== 'object' || typeof item.provider !== 'string' || !item.provider.trim() || typeof item.model !== 'string' || !item.model.trim()) {
          issues.push({ message: `tiers.${tierName}.dsh[${idx}] requires non-empty provider and model` })
          return null
        }
        return {
          provider: item.provider.trim(),
          model: item.model.trim(),
          ...(typeof item.reasoningEffort === 'string' && item.reasoningEffort.trim() ? { reasoningEffort: item.reasoningEffort.trim() } : {}),
          ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
        }
      }).filter(Boolean)
    }
  }
  if (raw.cli !== undefined) {
    if (!Array.isArray(raw.cli)) {
      issues.push({ message: `tiers.${tierName}.cli must be an array` })
    } else {
      out.cli = raw.cli.map((item, idx) => {
        if (!item || typeof item !== 'object' || !CLI_BACKENDS.includes(item.backend)) {
          issues.push({ message: `tiers.${tierName}.cli[${idx}].backend must be one of ${CLI_BACKENDS.join(', ')}` })
          return null
        }
        return {
          backend: item.backend,
          ...(typeof item.model === 'string' && item.model.trim() ? { model: item.model.trim() } : {}),
          ...(typeof item.effort === 'string' && item.effort.trim() ? { effort: item.effort.trim() } : {}),
          ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
        }
      }).filter(Boolean)
    }
  }
  return out
}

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

  const tiers = {}
  if (src.tiers !== undefined && (!src.tiers || typeof src.tiers !== 'object' || Array.isArray(src.tiers))) {
    issues.push({ message: 'tiers must be an object' })
  } else {
    for (const t of TIER_NAMES) {
      const base = DEFAULT_TIER_POLICIES[t]
      const rawTier = src.tiers === undefined ? undefined : src.tiers[t]
      const validated = rawTier === undefined ? {} : validateTierEntry(t, rawTier, issues)
      tiers[t] = {
        ...base,
        ...validated,
        dsh: Array.isArray(validated.dsh) ? validated.dsh : base.dsh.map(route => ({ ...route })),
        cli: Array.isArray(validated.cli) ? validated.cli : base.cli.map(route => ({ ...route })),
      }
    }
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
      allowLocalModels: new VolatileRef(allowLocalModels),
      localProviders: new VolatileRef(localProviders),
      maxConcurrentCli: new VolatileRef(maxConcurrentCli),
      cooldownMs: new VolatileRef(cooldownMs),
      defaultTimeoutMs: new VolatileRef(defaultTimeoutMs),
      maxRuns: new VolatileRef(maxRuns),
      ledgerFile: new VolatileRef(ledgerFile),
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
