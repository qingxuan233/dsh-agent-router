/**
 * Task difficulty classifier and default multi-agent routing policies.
 * Tiers are configurable; T1-T4 remain the default presets.
 * @module dsh-agent-router/lib/classifier
 */

export const TIERS = ['T1', 'T2', 'T3', 'T4']
export const DOMAINS = ['general', 'code', 'research', 'review']

import { DEFAULT_TIER_POLICIES } from './defaults.js'
import { scoreModelForTier } from './model-score.js'
import {
  normalizeTierEntries,
  nextNormalTier,
  resolveTierRef,
  sortTierEntries,
  sortedNormalTiers,
  tierKeyForScoring,
} from './tier-presets.js'

export { DEFAULT_TIER_POLICIES }

const REVIEW_RE = /\b(review|audit|critique|verify|inspect|second opinion|security check|diff check|penetration|pentest)\b|代码审查|评审|复核|审计|验收|挑刺|第二意见|交叉验证|安全检查/iu
// Mutating action verbs. A task that asks for changes must not be routed to a
// read-only review tier just because it mentions "review" (e.g. "fix the bug
// found in review"). Noun forms ("changes", "updated") are intentionally not
// matched, so a pure review of recent changes still counts as review intent.
const ACTION_RE = /\b(fix|implement|add|create|build|refactor|rename|rewrite|write|patch|apply|update|change|remove|delete|drop|migrate|upgrade|merge|commit|deploy|install|generate|repair|resolve|address|modify)\b|修复|实现|新增|添加|创建|重构|改名|重命名|改写|编写|修改|更新|更换|删除|移除|合并|提交|部署|安装|生成|补上|加上|改成|调整为/iu
const RESEARCH_RE = /\b(search|summarize|summary|extract|scan|grep|find|list|overview|explain|translate|read)\b|搜索|检索|查找|总结|摘要|梳理|扫描|翻译|整理|统计/iu
const CODE_RE = /\b(implement|fix|bug|test|refactor|write|build|create|patch|script|endpoint|plugin|module|migrate)\b|实现|修复|编写|测试|重构|开发|脚本|接口|插件|模块|迁移|调试/iu
const HARD_RE = /\b(architect|architecture|cross[-\s]?module|multi[-\s]?file|system design|concurrency|race condition|deadlock|reverse|deobfuscate|security|vulnerability|root cause|distributed|kernel|compiler|migration plan|deep debug|memory leak|stack overflow|segfault)\b|架构|跨模块|多模块|并发|竞态|死锁|逆向|混淆|安全|漏洞|根因|疑难|复杂|全链路|迁移方案|大型重构|内存泄漏/iu
const LOCAL_REFACTOR_RE = /\b(extract helper|extract function|rename variable|clean up|simplify function|split helper)\b|局部重构|提取函数|简化函数|拆分辅助/iu
const EASY_RE = /\b(typo|rename|format|lint|readme|comment|docstring|list files|count|simple|quick|trivial|one[-\s]?liner)\b|拼写|重命名|格式化|注释|简单|快速|列出|统计行数|摘要|翻译/iu
const FILE_PATH_RE = /(?:[A-Za-z]:\\|\/|\b[\w.-]+\/)+[\w.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|jsonc?|ya?ml|md|css|html|sh|ps1|toml)\b/gi
const NEGATION_RE = /\b(no|not|without|never|don't|dont|avoid)\b|无需|不需要|不要|不用|避免|排除/iu
const FENCED_CODE_RE = /```[\s\S]*?```|`[^`\n]*`/g

/**
 * Per-domain signal weights. Review is handled before scoring; the table keeps
 * code/general slightly more sensitive to hard signals than read-only research.
 */
const DOMAIN_WEIGHTS = Object.freeze({
  code: { hard: 1.5, easy: 1.0, length: 0.4, bullets: 0.35, paths: 0.35, short: 0.5, structuralCap: 0.9 },
  research: { hard: 1.1, easy: 1.2, length: 0.3, bullets: 0.25, paths: 0.2, short: 0.6, structuralCap: 0.7 },
  general: { hard: 1.4, easy: 1.0, length: 0.4, bullets: 0.35, paths: 0.35, short: 0.5, structuralCap: 0.9 },
  review: { hard: 1.5, easy: 1.0, length: 0.4, bullets: 0.35, paths: 0.35, short: 0.5, structuralCap: 0.9 },
})

function round(value, digits = 2) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function unique(values) {
  return [...new Set(values)]
}

/**
 * Drop fenced/inline code from the semantic scan. A pasted stack trace or log
 * should not classify a task as hard merely because it mentions "deadlock".
 */
function stripCodeBlocks(text) {
  return text.replace(FENCED_CODE_RE, ' ')
}

function keywordMatches(regex, text, { negation = false } = {}) {
  const flags = regex.flags.includes('g') ? regex.flags : regex.flags + 'g'
  const matches = []
  for (const match of text.matchAll(new RegExp(regex.source, flags))) {
    const index = match.index ?? 0
    if (negation) {
      const before = text.slice(Math.max(0, index - 28), index)
      if (NEGATION_RE.test(before)) continue
    }
    matches.push({ value: match[0], index })
  }
  return matches
}

function detectDomainFrom(text) {
  const semanticText = stripCodeBlocks(text)
  const reviewHit = keywordMatches(REVIEW_RE, semanticText, { negation: true }).length > 0
  const actionHit = keywordMatches(ACTION_RE, semanticText, { negation: true }).length > 0
  if (reviewHit && !actionHit) return 'review'
  if (keywordMatches(CODE_RE, semanticText).length > 0 || keywordMatches(LOCAL_REFACTOR_RE, semanticText).length > 0) return 'code'
  if (keywordMatches(RESEARCH_RE, semanticText).length > 0) return 'research'
  return 'general'
}

/**
 * Detect domain from task text when omitted.
 * @param {string} text
 * @returns {'general'|'code'|'research'|'review'}
 */
export function detectDomain(text) {
  return detectDomainFrom(String(text ?? ''))
}

function resolveTierMap(tiers) {
  if (tiers && typeof tiers === 'object' && !Array.isArray(tiers) && Object.keys(tiers).length > 0) {
    return tiers
  }
  return DEFAULT_TIER_POLICIES
}

function tierNameOf(entry, id) {
  return entry?.name || entry?.label || id
}

function boundsOf(normalEntries) {
  return normalEntries.map(([id, entry]) => ({
    id,
    name: tierNameOf(entry, id),
    minScore: entry.minScore,
    maxScore: entry.maxScore,
  }))
}

function thresholdsOf(normalEntries) {
  return {
    t1Max: normalEntries[0]?.[1]?.maxScore ?? null,
    t3Min: normalEntries[1]?.[1]?.minScore ?? null,
  }
}

/**
 * Classify task difficulty into the configured tiers with weighted, explainable signals.
 *
 * Rules are deterministic and local: intent keywords are matched outside code
 * fences, negated hard signals are skipped, and structural signals are capped.
 * Low confidence near the next tier boundary promotes when several complexity
 * signals agree, so confidence is part of the decision rather than a label.
 *
 * @param {{ task: string, tier?: string, domain?: string, tiers?: Record<string, any> }} input
 * @returns {{
 *   tier: string, tierName: string, domain: string, score: number,
 *   confidence: 'high'|'medium'|'low', confidenceScore: number,
 *   boundaryMargin: number, promoted: boolean, tierBeforePromotion?: string,
 *   signals: Array<{ id: string, delta: number, detail: string }>,
 *   reasons: string[], source: 'explicit'|'auto',
 *   thresholds: { t1Max: number|null, t3Min: number|null },
 *   bounds: Array<{ id: string, name: string, minScore: number, maxScore: number|null }>,
 * }}
 */
export function classifyTask(input) {
  const text = String(input?.task ?? '').trim()
  const semanticText = stripCodeBlocks(text)
  const domain = DOMAINS.includes(input?.domain) ? input.domain : detectDomainFrom(text)
  let tiers = resolveTierMap(input?.tiers)
  let normalEntries = sortedNormalTiers(tiers)
  if (normalEntries.length === 0) {
    tiers = DEFAULT_TIER_POLICIES
    normalEntries = sortedNormalTiers(tiers)
  }
  const thresholds = thresholdsOf(normalEntries)
  const bounds = boundsOf(normalEntries)

  const explicitId = resolveTierRef(input?.tier, tiers)
  if (explicitId) {
    const entry = tiers[explicitId]
    const name = tierNameOf(entry, explicitId)
    return {
      tier: explicitId,
      tierName: name,
      domain,
      score: Number.isFinite(entry.minScore) ? entry.minScore : normalEntries.length + 1,
      confidence: 'high',
      confidenceScore: 1,
      boundaryMargin: 1.5,
      promoted: false,
      signals: [{ id: 'explicit_tier', delta: 0, detail: `explicitly requested ${name} (${explicitId})` }],
      reasons: [`explicitly requested ${name} (${explicitId})`],
      source: 'explicit',
      thresholds,
      bounds,
    }
  }

  if (domain === 'review') {
    // Several review tiers are allowed; pick the first in sorted (id) order so
    // the result never depends on object key order.
    const reviewId = sortTierEntries(tiers).find(([, entry]) => entry?.role === 'review')?.[0]
      || normalEntries[normalEntries.length - 1]?.[0]
    const reviewEntry = tiers[reviewId]
    const name = tierNameOf(reviewEntry, reviewId)
    return {
      tier: reviewId,
      tierName: name,
      domain,
      score: Number.isFinite(reviewEntry?.minScore) ? reviewEntry.minScore : normalEntries.length + 1,
      confidence: 'high',
      confidenceScore: 1,
      boundaryMargin: 1.5,
      promoted: false,
      signals: [{ id: 'review_intent', delta: 4, detail: 'review/audit intent' }],
      reasons: ['review/audit intent detected'],
      source: 'auto',
      thresholds,
      bounds,
    }
  }

  const hardHits = keywordMatches(HARD_RE, semanticText, { negation: true })
  const easyHits = keywordMatches(EASY_RE, semanticText)
  const codeHits = keywordMatches(CODE_RE, semanticText)
  const localHits = keywordMatches(LOCAL_REFACTOR_RE, semanticText)
  const weights = DOMAIN_WEIGHTS[domain] || DOMAIN_WEIGHTS.general
  const signals = []
  const reasons = []

  if (hardHits.length > 0) {
    let delta = weights.hard
    let detail = unique(hardHits.map(hit => hit.value.toLowerCase())).slice(0, 4).join(', ')
    if (domain === 'research' && codeHits.length === 0) {
      delta *= 0.75
      detail += ' (damped for read-only research intent)'
    }
    signals.push({ id: 'hard', delta: round(delta), detail })
    reasons.push('high-complexity engineering signals matched')
  }

  const isLocalRefactor = localHits.length > 0 && hardHits.length === 0
  if (isLocalRefactor) {
    signals.push({
      id: 'local_refactor',
      delta: 0,
      detail: unique(localHits.map(hit => hit.value.toLowerCase())).join(', '),
    })
    reasons.push('scoped local refactor signal matched')
  }

  if (easyHits.length > 0 || (domain === 'research' && hardHits.length === 0)) {
    signals.push({
      id: 'easy',
      delta: -weights.easy,
      detail: easyHits.length > 0
        ? unique(easyHits.map(hit => hit.value.toLowerCase())).slice(0, 4).join(', ')
        : 'research/summary intent',
    })
    reasons.push('lightweight reconnaissance/summary signals matched')
  }

  if (semanticText.length > 1500) {
    signals.push({ id: 'length', delta: weights.length, detail: `${semanticText.length} chars` })
    reasons.push('long detailed specification (>1500 chars)')
  } else if (semanticText.length < 180 && hardHits.length === 0 && codeHits.length === 0 && !isLocalRefactor) {
    signals.push({ id: 'short', delta: -weights.short, detail: `${semanticText.length} chars` })
    reasons.push('short bounded prompt')
  }

  const bulletCount = (semanticText.match(/(?:^|\n)\s*(?:[-*]|\d+\.)\s+/g) || []).length
  if (bulletCount >= 5) {
    signals.push({ id: 'bullets', delta: weights.bullets, detail: `${bulletCount} items` })
    reasons.push(`multi-requirement checklist (${bulletCount} items)`)
  }

  const uniquePaths = new Set((semanticText.match(new RegExp(FILE_PATH_RE.source, 'gi')) || []).map(path => path.toLowerCase()))
  if (uniquePaths.size >= 4) {
    signals.push({ id: 'paths', delta: weights.paths, detail: `${uniquePaths.size} files` })
    reasons.push(`multi-file scope (${uniquePaths.size} paths referenced)`)
  }

  if (text.includes('```')) {
    signals.push({ id: 'code_block', delta: 0, detail: 'fenced code/log content ignored for intent keywords' })
  }

  const structuralTotal = signals
    .filter(signal => signal.id === 'length' || signal.id === 'bullets' || signal.id === 'paths')
    .reduce((sum, signal) => sum + signal.delta, 0)
  if (structuralTotal > weights.structuralCap) {
    signals.push({
      id: 'structural_cap',
      delta: round(weights.structuralCap - structuralTotal),
      detail: `structural signals capped at ${weights.structuralCap}`,
    })
    reasons.push(`structural signals capped at ${weights.structuralCap}`)
  }

  if (hardHits.length > 0 && easyHits.length > 0) {
    reasons.push('conflicting lightweight and high-complexity signals')
  }

  const score = round(2 + signals.reduce((sum, signal) => sum + signal.delta, 0))
  let chosen = normalEntries[0]
  for (const entry of normalEntries) {
    if (score >= (entry[1].minScore ?? 0)) chosen = entry
  }
  let tier = chosen[0]
  let tierName = tierNameOf(chosen[1], tier)

  const boundaries = unique(normalEntries.flatMap(([, entry]) => {
    const values = []
    if (Number.isFinite(entry.maxScore)) values.push(entry.maxScore)
    if (Number.isFinite(entry.minScore) && entry.minScore > 0) values.push(entry.minScore)
    return values
  }))
  const margin = boundaries.length > 0
    ? Math.min(...boundaries.map(boundary => Math.abs(score - boundary)))
    : 1.5
  const confidence = margin >= 0.75 ? 'high' : (margin >= 0.35 ? 'medium' : 'low')
  const confidenceScore = round(Math.min(1, margin / 1.5))
  const positiveSignals = signals.filter(signal => signal.delta > 0).length
  let promoted = false
  let tierBeforePromotion
  const tierIndex = normalEntries.findIndex(([id]) => id === tier)
  const nextTier = tierIndex >= 0 ? normalEntries[tierIndex + 1] : null
  if (
    tierIndex >= 1
    && nextTier
    && confidence === 'low'
    && score >= (nextTier[1].minScore ?? 0) - 0.35
    && score < (nextTier[1].minScore ?? 0)
    && positiveSignals >= 2
    && (domain === 'code' || domain === 'general')
  ) {
    tierBeforePromotion = tier
    tier = nextTier[0]
    tierName = tierNameOf(nextTier[1], tier)
    promoted = true
    reasons.push(`low confidence near the ${tierName} boundary with multiple complexity signals; promoted to ${tier} (${tierName})`)
  }

  if (reasons.length === 0) reasons.push('standard single-scope task baseline')
  return {
    tier,
    tierName,
    domain,
    score,
    confidence,
    confidenceScore,
    boundaryMargin: round(margin),
    promoted,
    ...(promoted ? { tierBeforePromotion } : {}),
    signals,
    reasons,
    source: 'auto',
    thresholds,
    bounds,
  }
}

/**
 * Return the next tier for failure escalation, or null when already top-tier.
 *
 * With a tier map, an explicit valid `escalateTo` wins; otherwise the next
 * normal tier by score order is used. The legacy two-argument-free call keeps
 * the original T1 → T2 → T3 behavior.
 *
 * @param {string} tier
 * @param {Record<string, any>} [tiers]
 * @returns {string|null}
 */
export function nextEscalationTier(tier, tiers) {
  if (!tiers || typeof tiers !== 'object') {
    if (tier === 'T1') return 'T2'
    if (tier === 'T2') return 'T3'
    return null
  }
  const entry = tiers[tier]
  if (!entry) return null
  if (entry.escalateTo === null) return null
  if (typeof entry.escalateTo === 'string' && entry.escalateTo !== tier && tiers[entry.escalateTo]) {
    return entry.escalateTo
  }
  return nextNormalTier(tier, tiers)
}

/**
 * Merge user-configured tier overrides over defaults.
 * @param {Record<string, any>} [override]
 * @returns {typeof DEFAULT_TIER_POLICIES}
 */
export function mergeTierPolicies(override) {
  return normalizeTierEntries(override, {
    authoritative: false,
    baseTiers: DEFAULT_TIER_POLICIES,
  }).tiers
}

/**
 * Recommend ordered DSH routes for a given tier from a live catalog array
 * (`[{ id: providerId, models: [{ id: modelId, efforts?: string[] }] }]`).
 */
export function recommendCatalogRoutes(catalog, { tier, tiers, parentRoute = null, limit = 4 } = {}) {
  if (!Array.isArray(catalog) || catalog.length === 0) return []
  const scoreTier = tiers ? tierKeyForScoring(tier, tiers) : tier
  const candidates = []
  for (const prov of catalog) {
    if (!prov?.id || !Array.isArray(prov.models)) continue
    for (const m of prov.models) {
      if (!m?.id) continue
      const score = scoreModelForTier(m.id, scoreTier, parentRoute?.model)
      if (score <= -50) continue
      candidates.push({
        kind: 'dsh',
        provider: prov.id,
        model: m.id,
        score,
        note: `Auto-matched from live catalog (${tier})`,
      })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  return candidates.slice(0, limit).map(({ score: _score, ...rest }) => rest)
}
