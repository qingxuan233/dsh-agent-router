/**
 * Configurable difficulty tier metadata, layout presets, normalization, and
 * helper lookups shared by the Host and the browser UI.
 *
 * Zero imports by design so `scripts/build-client.mjs` can inline this module
 * verbatim into the committed `client.js` artifact.
 *
 * @module dsh-agent-router/lib/tier-presets
 */

export const TIER_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
export const MAX_TIERS = 10
export const MAX_TIER_NAME = 40
export const DEFAULT_TIER_LAYOUT = 'default'
export const TIER_ROLES = Object.freeze(['normal', 'review'])
export const PREFER_BACKENDS = Object.freeze(['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity'])
export const TIER_CLI_BACKENDS = Object.freeze(['claude', 'codex', 'gemini', 'opencode', 'antigravity'])

const TOOL_POLICY_NAME = /^[A-Za-z0-9_.:-]{1,80}$/
const MAX_POLICY_TOOLS = 32

/**
 * Normalize a tier's declarative `toolPolicies` value while rejecting unsafe or
 * malformed tool names. Kept dependency-free because this module is inlined
 * into the browser bundle.
 * @param {unknown} value
 * @returns {{ allow?: string[], deny?: string[] } | undefined}
 */
export function normalizeToolPolicy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out = {}
  for (const key of ['allow', 'deny']) {
    if (!Object.hasOwn(value, key) || !Array.isArray(value[key])) continue
    const list = []
    for (const item of value[key]) {
      if (typeof item !== 'string') continue
      const name = item.trim()
      if (!TOOL_POLICY_NAME.test(name) || list.includes(name)) continue
      list.push(name)
      if (list.length >= MAX_POLICY_TOOLS) break
    }
    if (list.length > 0) out[key] = list
  }
  return Object.keys(out).length > 0 ? out : undefined
}

const BAND_SCORE_KEY = Object.freeze({ light: 'T1', standard: 'T2', heavy: 'T3', review: 'T4' })

function round(value, digits = 2) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = clone(v)
    return out
  }
  return value
}

function cleanText(value, limit = Infinity) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text.length > limit ? text.slice(0, limit) : text
}

/** Default four-tier skeleton. Route chains are attached by `lib/defaults.js`. */
export const DEFAULT_TIER_SKELETON = Object.freeze([
  Object.freeze({
    id: 'T1',
    name: '轻量检索',
    description: '搜索、总结、格式转换等小任务',
    role: 'normal',
    minScore: 0,
    maxScore: 1.5,
  }),
  Object.freeze({
    id: 'T2',
    name: '标准开发',
    description: '常规编码、单元测试、普通修复',
    role: 'normal',
    minScore: 1.5,
    maxScore: 3,
  }),
  Object.freeze({
    id: 'T3',
    name: '复杂攻坚',
    description: '架构设计、跨模块重构、疑难排错',
    role: 'normal',
    minScore: 3,
    maxScore: null,
  }),
  Object.freeze({
    id: 'T4',
    name: '审查验收',
    description: '代码审查、安全审计、交叉验证',
    role: 'review',
    minScore: null,
    maxScore: null,
  }),
])

/** Ready-made tier layouts offered to non-technical users. */
export const TIER_LAYOUT_PRESETS = Object.freeze({
  default: Object.freeze({
    label: '默认四档',
    description: '轻量 / 标准 / 复杂 / 审查',
    tiers: Object.freeze(DEFAULT_TIER_SKELETON.map(entry => ({ ...entry }))),
  }),
  compact: Object.freeze({
    label: '精简三档',
    description: '轻量 / 标准 / 审查',
    tiers: Object.freeze([
      { id: 'T1', name: '快速处理', description: '搜索、总结、格式转换等小任务', role: 'normal', minScore: 0, maxScore: 2 },
      { id: 'T2', name: '标准开发', description: '常规编码、单测、普通修复与较复杂任务', role: 'normal', minScore: 2, maxScore: null },
      { id: 'T4', name: '审查验收', description: '代码审查、安全审计、交叉验证', role: 'review', minScore: null, maxScore: null },
    ]),
  }),
  fast: Object.freeze({
    label: '极速两档',
    description: '快速 / 深度（审查任务走最高档）',
    tiers: Object.freeze([
      { id: 'T1', name: '快速处理', description: '日常小任务，优先低成本快速模型', role: 'normal', minScore: 0, maxScore: 2.5 },
      { id: 'T3', name: '深度攻坚', description: '复杂实现、架构设计、疑难排错', role: 'normal', minScore: 2.5, maxScore: null },
    ]),
  }),
})

const SKELETON_BY_ID = Object.freeze(Object.fromEntries(DEFAULT_TIER_SKELETON.map(entry => [entry.id, entry])))

function coerceScore(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return fallback
  return round(n)
}

function coerceMaxScore(value, minScore, fallback = null) {
  // `undefined`/`''` mean "not provided" (v1 tier maps, partial overrides) and
  // fall back to the inherited bound. `null` is an explicit "no upper limit"
  // and must not be replaced by the inherited bound.
  if (value === undefined || value === '') return fallback
  if (value === null) return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= minScore) return fallback
  return round(n)
}

/**
 * Filter and normalize a DSH route array. Invalid entries are dropped.
 * @param {unknown} list
 * @param {Array<Record<string, any>>} [fallback]
 */
export function sanitizeDshRoutes(list, fallback = []) {
  if (!Array.isArray(list)) return fallback.map(route => ({ ...route }))
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const provider = cleanText(item.provider)
    const model = cleanText(item.model)
    if (!provider || !model) continue
    const route = { provider, model }
    const effort = cleanText(item.reasoningEffort)
    if (effort) route.reasoningEffort = effort
    const note = cleanText(item.note)
    if (note) route.note = note
    out.push(route)
  }
  return out
}

/**
 * Filter and normalize a local CLI route array. Unknown backends are dropped.
 * @param {unknown} list
 * @param {Array<Record<string, any>>} [fallback]
 */
export function sanitizeCliRoutes(list, fallback = []) {
  if (!Array.isArray(list)) return fallback.map(route => ({ ...route }))
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const backend = cleanText(item.backend)
    if (!TIER_CLI_BACKENDS.includes(backend)) continue
    const route = { backend }
    const model = cleanText(item.model)
    if (model) route.model = model
    const effort = cleanText(item.effort)
    if (effort) route.effort = effort
    const note = cleanText(item.note)
    if (note) route.note = note
    out.push(route)
  }
  return out
}

function entryName(entry, id) {
  return cleanText(entry?.name, MAX_TIER_NAME) || cleanText(entry?.label, MAX_TIER_NAME) || id
}

const KNOWN_TIER_KEYS = new Set([
  'name', 'label', 'description', 'role', 'minScore', 'maxScore',
  'preferBackend', 'escalateTo', 'dsh', 'cli', 'toolPolicies',
])
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Keep forward-compatible fields that this build does not know about, so a
 * newer config saved by a newer build is not silently downgraded. `label` is a
 * v1 alias that is migrated into `name` and therefore not preserved.
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
function pickTierExtras(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const extras = {}
  for (const [key, value] of Object.entries(raw)) {
    if (KNOWN_TIER_KEYS.has(key) || UNSAFE_OBJECT_KEYS.has(key)) continue
    extras[key] = value
  }
  return extras
}

function normalizeOne(id, raw, fallback, warnings) {
  const base = (fallback && fallback[id]) || SKELETON_BY_ID[id] || {}
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const extras = pickTierExtras(src)
  const roleRaw = src.role === 'review' ? 'review' : (src.role === 'normal' ? 'normal' : base.role)
  const role = roleRaw === 'review' ? 'review' : 'normal'
  const name = entryName({ name: src.name ?? src.label ?? base.name }, id)
  const description = cleanText(src.description ?? base.description, 160)
  const minScore = role === 'review' ? null : coerceScore(src.minScore, coerceScore(base.minScore, 0))
  const maxScore = role === 'review'
    ? null
    : coerceMaxScore(src.maxScore, minScore, coerceMaxScore(base.maxScore, minScore, null))
  const preferBackend = PREFER_BACKENDS.includes(src.preferBackend)
    ? src.preferBackend
    : (PREFER_BACKENDS.includes(base.preferBackend) ? base.preferBackend : 'auto')
  const dshRaw = src.dsh !== undefined ? src.dsh : base.dsh
  const cliRaw = src.cli !== undefined ? src.cli : base.cli
  const dsh = sanitizeDshRoutes(dshRaw, [])
  const cli = sanitizeCliRoutes(cliRaw, [])
  if (Array.isArray(dshRaw) && dsh.length < dshRaw.length) {
    warnings.push(`档位「${name}」有 ${dshRaw.length - dsh.length} 条 DSH 路由缺少 provider/model，已忽略`)
  }
  if (Array.isArray(cliRaw) && cli.length < cliRaw.length) {
    warnings.push(`档位「${name}」有 ${cliRaw.length - cli.length} 条 CLI 路由后端无效，已忽略`)
  }
  const escalateTo = src.escalateTo !== undefined ? src.escalateTo : base.escalateTo
  const toolPolicies = normalizeToolPolicy(src.toolPolicies ?? base.toolPolicies)
  return {
    ...extras,
    name,
    description,
    role,
    minScore,
    maxScore,
    preferBackend,
    escalateTo: escalateTo === null ? null : (typeof escalateTo === 'string' ? escalateTo : undefined),
    dsh,
    cli,
    ...(toolPolicies ? { toolPolicies } : {}),
  }
}

/**
 * Sort tier entries by score: normal tiers ascending, review tiers last.
 * @param {Record<string, any>} tiers
 * @returns {Array<[string, any]>}
 */
export function sortTierEntries(tiers) {
  const entries = Object.entries(tiers && typeof tiers === 'object' ? tiers : {})
    .filter(([, entry]) => entry && typeof entry === 'object')
  entries.sort((a, b) => {
    const aReview = a[1].role === 'review'
    const bReview = b[1].role === 'review'
    if (aReview !== bReview) return aReview ? 1 : -1
    if (aReview && bReview) return a[0].localeCompare(b[0])
    const aMin = Number.isFinite(a[1].minScore) ? a[1].minScore : Number.POSITIVE_INFINITY
    const bMin = Number.isFinite(b[1].minScore) ? b[1].minScore : Number.POSITIVE_INFINITY
    if (aMin !== bMin) return aMin - bMin
    return a[0].localeCompare(b[0])
  })
  return entries
}

/** @param {Record<string, any>} tiers */
export function sortedNormalTiers(tiers) {
  return sortTierEntries(tiers).filter(([, entry]) => entry.role !== 'review')
}

/** @param {Record<string, any>} tiers */
export function tierCount(tiers) {
  return Object.keys(tiers && typeof tiers === 'object' ? tiers : {}).length
}

/** @param {string} id @param {Record<string, any>} tiers */
export function isReviewTier(id, tiers) {
  return tiers?.[id]?.role === 'review'
}

/**
 * Coarse capability band used by model scoring and CLI ordering.
 * @param {string} id
 * @param {Record<string, any>} tiers
 * @returns {'light'|'standard'|'heavy'|'review'}
 */
export function tierBand(id, tiers) {
  if (isReviewTier(id, tiers)) return 'review'
  const normals = sortedNormalTiers(tiers)
  const index = normals.findIndex(([tierId]) => tierId === id)
  if (index < 0) return 'standard'
  // A single normal tier is both the lowest and the highest tier; score the
  // catch-all as balanced instead of arbitrarily picking the 'light' path.
  if (normals.length === 1) return 'standard'
  if (index === 0) return 'light'
  if (index === normals.length - 1) return 'heavy'
  return 'standard'
}

/**
 * Map an arbitrary tier id to the legacy T1-T4 key used by `model-score`.
 * @param {string} id
 * @param {Record<string, any>} tiers
 */
export function tierKeyForScoring(id, tiers) {
  if (tiers && typeof tiers === 'object' && tiers[id]) return BAND_SCORE_KEY[tierBand(id, tiers)]
  return BAND_SCORE_KEY[id] ? id : 'T2'
}

/**
 * Next normal tier by score order, or null at the top.
 * @param {string} id
 * @param {Record<string, any>} tiers
 */
export function nextNormalTier(id, tiers) {
  const normals = sortedNormalTiers(tiers)
  const index = normals.findIndex(([tierId]) => tierId === id)
  if (index < 0) return null
  return normals[index + 1]?.[0] ?? null
}

/**
 * Compute the score range for a normal tier placed after the current highest
 * normal tier. When that tier is unbounded it must be narrowed to make room;
 * the returned `narrowLastTo` tells the caller which upper bound to write.
 * The caller is responsible for inserting the new tier.
 * @param {Record<string, any>} tiers
 * @param {string|null} [excludeId] tier being moved to the top
 * @returns {{ minScore: number, lastId: string|null, narrowLastTo: number|null }}
 */
export function nextTopRange(tiers, excludeId = null) {
  const others = { ...(tiers && typeof tiers === 'object' ? tiers : {}) }
  if (excludeId) delete others[excludeId]
  const normals = sortedNormalTiers(others)
  const lastId = normals[normals.length - 1]?.[0] || null
  const last = lastId ? others[lastId] : null
  if (!last) return { minScore: 0, lastId: null, narrowLastTo: null }
  if (Number.isFinite(last.maxScore)) {
    return { minScore: last.maxScore, lastId, narrowLastTo: null }
  }
  const minScore = round((Number(last.minScore) || 0) + 1)
  return { minScore, lastId, narrowLastTo: minScore }
}

/**
 * Resolve a tier reference by id or display name (case-insensitive).
 * @param {unknown} ref
 * @param {Record<string, any>} tiers
 * @returns {string|null}
 */
export function resolveTierRef(ref, tiers) {
  const key = cleanText(ref)
  if (!key || !tiers || typeof tiers !== 'object') return null
  if (tiers[key]) return key
  const needle = key.toLowerCase()
  for (const [id, entry] of Object.entries(tiers)) {
    if (id.toLowerCase() === needle) return id
    if (entryName(entry, id).toLowerCase() === needle) return id
  }
  return null
}

function repairRanges(entries, warnings) {
  const normals = sortedNormalTiers(entries)
  for (let i = 1; i < normals.length; i += 1) {
    const prev = normals[i - 1][1]
    const current = normals[i][1]
    if (prev.maxScore !== null && current.minScore >= prev.maxScore) continue
    warnings.push(`档位「${prev.name}」与「${current.name}」的分数区间重叠，已自动收窄`)
    // A bounded previous tier already has a usable boundary. An unbounded one
    // must be narrowed here as well, otherwise it keeps swallowing the current
    // tier's range and the overlap is never actually repaired.
    const boundary = prev.maxScore !== null
      ? prev.maxScore
      : (current.minScore > prev.minScore ? current.minScore : round(prev.minScore + 1))
    prev.maxScore = boundary
    current.minScore = boundary
    if (current.maxScore !== null && current.maxScore <= boundary) current.maxScore = null
  }
}

function uniqueNames(entries, warnings) {
  const seen = new Map()
  for (const [id, entry] of sortTierEntries(entries)) {
    const key = entry.name.toLowerCase()
    if (!key) {
      warnings.push(`档位 ${id} 的名称不能为空，已使用 id 代替`)
      entry.name = id
      continue
    }
    if (seen.has(key)) {
      warnings.push(`档位名称重复：「${entry.name}」，已自动改为「${entry.name}（${id}）」`)
      entry.name = `${entry.name}（${id}）`.slice(0, MAX_TIER_NAME)
    }
    seen.set(entry.name.toLowerCase(), id)
  }
}

function resolveEscalations(entries, warnings) {
  const normals = sortedNormalTiers(entries)
  for (const [id, entry] of sortTierEntries(entries)) {
    if (entry.role === 'review') {
      if (entry.escalateTo !== undefined && entry.escalateTo !== null) {
        if (!entries[entry.escalateTo] || entry.escalateTo === id) {
          warnings.push(`档位「${entry.name}」的升阶目标不存在，已清除`)
          entry.escalateTo = null
        }
      } else {
        entry.escalateTo = null
      }
      continue
    }
    const nextId = normals.findIndex(([tierId]) => tierId === id) >= 0
      ? nextNormalTier(id, entries)
      : null
    if (entry.escalateTo === undefined) {
      entry.escalateTo = nextId
      continue
    }
    if (entry.escalateTo === null) continue
    if (!entries[entry.escalateTo] || entry.escalateTo === id) {
      warnings.push(`档位「${entry.name}」的升阶目标不存在，已改为${nextId ? `「${entries[nextId].name}」` : '无'}`)
      entry.escalateTo = nextId
    }
  }
}

/**
 * Normalize a tier map into the current schema.
 *
 * - `authoritative: true` uses exactly the supplied ids (removed tiers stay removed).
 * - `authoritative: false` merges supplied overrides over `baseTiers` by id.
 * - Invalid input falls back to `baseTiers`, then to the built-in skeleton.
 *
 * `issues` are blocking problems that cannot be repaired safely (for example a
 * map without any normal tier). `warnings` describe problems that were already
 * repaired automatically (overlaps, duplicate names, dropped routes, ...).
 *
 * @param {unknown} input
 * @param {{ authoritative?: boolean, baseTiers?: Record<string, any> }} [options]
 * @returns {{ tiers: Record<string, any>, issues: string[], warnings: string[] }}
 */
export function normalizeTierEntries(input, { authoritative = false, baseTiers = null } = {}) {
  const issues = []
  const warnings = []
  const fallback = baseTiers && typeof baseTiers === 'object'
    ? baseTiers
    : Object.fromEntries(DEFAULT_TIER_SKELETON.map(entry => [entry.id, { ...entry }]))
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : null

  let ids = []
  if (!source) {
    if (input !== undefined) warnings.push('档位配置无效，已恢复默认档位')
    ids = Object.keys(fallback)
  } else if (authoritative) {
    ids = Object.keys(source)
  } else {
    ids = [...new Set([...Object.keys(fallback), ...Object.keys(source)])]
  }

  if (ids.length === 0) {
    warnings.push('档位配置为空，已使用默认档位')
    ids = Object.keys(fallback)
  }
  if (ids.length > MAX_TIERS) {
    warnings.push(`档位数量不能超过 ${MAX_TIERS} 个，多余的档位已忽略`)
    ids = ids.slice(0, MAX_TIERS)
  }

  const entries = {}
  for (const id of ids) {
    if (!TIER_ID_RE.test(id)) {
      warnings.push(`档位 id「${id}」无效：需以字母开头，仅含字母、数字、- 或 _，已忽略`)
      continue
    }
    const raw = source && Object.prototype.hasOwnProperty.call(source, id) ? source[id] : undefined
    const base = fallback[id]
    entries[id] = normalizeOne(id, raw ?? base ?? {}, fallback, warnings)
  }

  if (Object.keys(entries).length === 0) {
    warnings.push('档位配置为空，已恢复默认档位')
    for (const [id, entry] of Object.entries(fallback)) entries[id] = normalizeOne(id, entry, fallback, warnings)
  }

  uniqueNames(entries, warnings)
  repairRanges(entries, warnings)
  resolveEscalations(entries, warnings)

  const normalCount = Object.values(entries).filter(entry => entry.role !== 'review').length
  if (normalCount === 0) {
    issues.push('至少需要保留一个普通（非审查）档位')
    const replacement = Object.fromEntries(
      Object.entries(fallback).map(([id, entry]) => [id, normalizeOne(id, entry, fallback, [])]),
    )
    uniqueNames(replacement, [])
    repairRanges(replacement, [])
    resolveEscalations(replacement, [])
    return { tiers: replacement, issues, warnings }
  }

  return { tiers: entries, issues, warnings }
}

/**
 * Strict structural validation over an already-normalized tier map.
 * @param {Record<string, any>} tiers
 * @returns {string[]}
 */
export function validateTierEntries(tiers) {
  const issues = []
  if (!tiers || typeof tiers !== 'object' || Array.isArray(tiers)) {
    return ['档位配置必须是对象（键为档位 id）']
  }
  const entries = Object.entries(tiers)
  if (entries.length === 0) return ['至少需要保留一个普通档位']
  if (entries.length > MAX_TIERS) issues.push(`档位数量不能超过 ${MAX_TIERS} 个`)

  const names = new Set()
  let normalCount = 0
  for (const [id, entry] of entries) {
    if (!TIER_ID_RE.test(id)) issues.push(`档位 id「${id}」无效`)
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`档位 ${id} 的配置无效`)
      continue
    }
    const name = cleanText(entry.name, MAX_TIER_NAME)
    if (!name) issues.push(`档位 ${id} 的名称不能为空`)
    const nameKey = name.toLowerCase()
    if (nameKey && names.has(nameKey)) issues.push(`档位名称重复：「${name}」`)
    names.add(nameKey)
    if (entry.role !== 'review') {
      normalCount += 1
      if (!Number.isFinite(entry.minScore) || entry.minScore < 0) {
        issues.push(`档位「${name || id}」的分数下限无效`)
      }
      if (entry.maxScore !== null && (!Number.isFinite(entry.maxScore) || entry.maxScore <= entry.minScore)) {
        issues.push(`档位「${name || id}」的分数上限必须大于下限`)
      }
    }
    if (!PREFER_BACKENDS.includes(entry.preferBackend)) {
      issues.push(`档位「${name || id}」的执行端倾向无效`)
    }
    if (entry.escalateTo !== null && entry.escalateTo !== undefined) {
      if (!tiers[entry.escalateTo] || entry.escalateTo === id) {
        issues.push(`档位「${name || id}」的升阶目标无效`)
      }
    }
    if (!Array.isArray(entry.dsh) || !Array.isArray(entry.cli)) {
      issues.push(`档位「${name || id}」的路由链格式无效`)
    }
  }
  if (normalCount === 0) issues.push('至少需要保留一个普通（非审查）档位')

  const normals = sortedNormalTiers(tiers)
  for (let i = 1; i < normals.length; i += 1) {
    const prev = normals[i - 1][1]
    const current = normals[i][1]
    if (prev.maxScore === null || current.minScore < prev.maxScore) {
      issues.push(`档位「${prev.name}」与「${current.name}」的分数区间重叠`)
    }
  }
  return issues
}

/**
 * Apply a layout preset while preserving routes for tiers with the same id.
 * New ids clone the closest existing tier's routing chain.
 * @param {Record<string, any>} tiers
 * @param {'default'|'compact'|'fast'|string} key
 * @returns {Record<string, any>}
 */
export function applyTierLayoutPreset(tiers, key) {
  const preset = TIER_LAYOUT_PRESETS[key]
  if (!preset) return clone(tiers || {})
  const current = tiers && typeof tiers === 'object' ? tiers : {}
  const currentEntries = sortTierEntries(current)
  const fallbackSeed = currentEntries.find(([, entry]) => entry.role !== 'review')?.[1] || currentEntries[0]?.[1] || null
  const next = {}
  for (const meta of preset.tiers) {
    const existing = current[meta.id]
    const seed = existing || fallbackSeed
    next[meta.id] = {
      ...(existing ? pickTierExtras(existing) : {}),
      ...meta,
      ...(seed ? {
        preferBackend: seed.preferBackend,
        dsh: clone(seed.dsh || []),
        cli: clone(seed.cli || []),
      } : { preferBackend: 'auto', dsh: [], cli: [] }),
      escalateTo: undefined,
    }
  }
  const normals = sortedNormalTiers(next)
  normals.forEach(([id], index) => {
    next[id].escalateTo = normals[index + 1]?.[0] ?? null
  })
  for (const entry of Object.values(next)) {
    if (entry.role === 'review') entry.escalateTo = null
  }
  return next
}
