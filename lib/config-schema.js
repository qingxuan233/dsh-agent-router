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

const BACKENDS = ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode']
const CLI_BACKENDS = ['claude', 'codex', 'gemini', 'opencode']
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

const tierOverrideSchema = s.object({
  preferBackend: s.union(BACKENDS.map(b => s.const(b))).description('Per-tier execution backend preference.'),
  escalateTo: s.union([
    ...TIER_NAMES.map(t => s.const(t)),
    s.const(null),
  ]).description('Next tier to escalate to when all candidates in this tier fail.'),
  dsh: s.array(dshRouteSchema).description('Ordered DSH native model candidates for this tier.'),
  cli: s.array(cliRouteSchema).description('Ordered local CLI candidates for this tier.'),
})

const tiersObjectSchema = s.object({
  T1: tierOverrideSchema.description('T1 Light / Reconnaissance routing policy.'),
  T2: tierOverrideSchema.description('T2 Standard / Execution routing policy.'),
  T3: tierOverrideSchema.description('T3 Hard / Architecture & Deep Debug routing policy.'),
  T4: tierOverrideSchema.description('T4 Review / Cross-Model Audit routing policy.'),
})

const rootSchema = s.object({
  preferBackend: s.union(BACKENDS.map(b => s.const(b)))
    .default('auto')
    .volatile()
    .description('Default execution backend preference across tiers.'),
  autoEscalate: s.boolean()
    .default(true)
    .volatile()
    .description('Automatically escalate to the next tier when all candidates fail.'),
  budgetGuard: s.boolean()
    .default(true)
    .volatile()
    .description('Prefer low-cost or local CLI routes when dsh-cost-meter reports budget near/at limit.'),
  peakAvoidance: s.boolean()
    .default(false)
    .volatile()
    .description('Deprioritize DeepSeek-family routes during 2x peak pricing windows.'),
  adaptiveRanking: s.boolean()
    .default(true)
    .volatile()
    .description('Adjust candidate ordering dynamically using EWMA latency and recent success rates.'),
  defaultBackground: s.boolean()
    .default(false)
    .volatile()
    .description('Run CLI dispatches asynchronously in the background queue by default.'),
  maxConcurrentCli: s.number()
    .step(1).min(1).max(16)
    .default(3)
    .volatile()
    .description('Maximum concurrent background CLI tasks.'),
  cooldownMs: s.number()
    .step(1).min(5000).max(3600000)
    .default(180000)
    .volatile()
    .description('Base circuit-breaker cooldown duration in milliseconds after a route failure.'),
  defaultTimeoutMs: s.number()
    .step(1).min(10000).max(1800000)
    .default(300000)
    .volatile()
    .description('Default CLI execution timeout in milliseconds.'),
  maxRuns: s.number()
    .step(1).min(20).max(2000)
    .default(200)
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

  const preferBackend = src.preferBackend === undefined ? 'auto' : src.preferBackend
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

  const autoEscalate = checkBool('autoEscalate', true)
  const budgetGuard = checkBool('budgetGuard', true)
  const peakAvoidance = checkBool('peakAvoidance', false)
  const adaptiveRanking = checkBool('adaptiveRanking', true)
  const defaultBackground = checkBool('defaultBackground', false)
  const maxConcurrentCli = checkInt('maxConcurrentCli', 3, 1, 16)
  const cooldownMs = checkInt('cooldownMs', 180000, 5000, 3600000)
  const defaultTimeoutMs = checkInt('defaultTimeoutMs', 300000, 10000, 1800000)
  const maxRuns = checkInt('maxRuns', 200, 20, 2000)

  let ledgerFile
  if (src.ledgerFile !== undefined) {
    if (typeof src.ledgerFile !== 'string') issues.push({ message: 'ledgerFile must be a string' })
    else ledgerFile = src.ledgerFile
  }

  let tiers
  if (src.tiers !== undefined) {
    if (!src.tiers || typeof src.tiers !== 'object' || Array.isArray(src.tiers)) {
      issues.push({ message: 'tiers must be an object' })
    } else {
      tiers = {}
      for (const t of TIER_NAMES) {
        if (src.tiers[t] !== undefined) {
          tiers[t] = validateTierEntry(t, src.tiers[t], issues)
        }
      }
    }
  }

  if (issues.length > 0) return { issues }

  return {
    value: {
      preferBackend: new VolatileRef(preferBackend),
      autoEscalate: new VolatileRef(autoEscalate),
      budgetGuard: new VolatileRef(budgetGuard),
      peakAvoidance: new VolatileRef(peakAvoidance),
      adaptiveRanking: new VolatileRef(adaptiveRanking),
      defaultBackground: new VolatileRef(defaultBackground),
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
