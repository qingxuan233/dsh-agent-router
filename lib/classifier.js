/**
 * Task difficulty classifier (T1-T4) and default multi-agent routing policies.
 * @module dsh-agent-router/lib/classifier
 */

export const TIERS = ['T1', 'T2', 'T3', 'T4']
export const DOMAINS = ['general', 'code', 'research', 'review']

import { DEFAULT_TIER_POLICIES } from './defaults.js'
import { scoreModelForTier } from './model-score.js'

export { DEFAULT_TIER_POLICIES }

const REVIEW_RE = /\b(review|audit|critique|verify|inspect|second opinion|security check|diff check|penetration|pentest)\b|代码审查|评审|复核|审计|验收|挑刺|第二意见|交叉验证|安全检查/iu
const RESEARCH_RE = /\b(search|summarize|summary|extract|scan|grep|find|list|overview|explain|translate|read)\b|搜索|检索|查找|总结|摘要|梳理|扫描|翻译|整理|统计/iu
const CODE_RE = /\b(implement|fix|bug|test|refactor|write|build|create|patch|script|endpoint|plugin|module|migrate)\b|实现|修复|编写|测试|重构|开发|脚本|接口|插件|模块|迁移|调试/iu
const HARD_RE = /\b(architect|architecture|cross[-\s]?module|multi[-\s]?file|system design|concurrency|race condition|deadlock|reverse|deobfuscate|security|vulnerability|root cause|distributed|kernel|compiler|migration plan|deep debug|memory leak|stack overflow|segfault)\b|架构|跨模块|多模块|并发|竞态|死锁|逆向|混淆|安全|漏洞|根因|疑难|复杂|全链路|迁移方案|大型重构|内存泄漏/iu
const LOCAL_REFACTOR_RE = /\b(extract helper|extract function|rename variable|clean up|simplify function|split helper)\b|局部重构|提取函数|简化函数|拆分辅助/iu
const EASY_RE = /\b(typo|rename|format|lint|readme|comment|docstring|list files|count|simple|quick|trivial|one[-\s]?liner)\b|拼写|重命名|格式化|注释|简单|快速|列出|统计行数|摘要|翻译/iu
const FILE_PATH_RE = /(?:[A-Za-z]:\\|\/|\b[\w.-]+\/)+[\w.-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|jsonc?|ya?ml|md|css|html|sh|ps1|toml)\b/gi

/**
 * Detect domain from task text when omitted.
 * @param {string} text
 * @returns {'general'|'code'|'research'|'review'}
 */
export function detectDomain(text) {
  if (REVIEW_RE.test(text)) return 'review'
  if (CODE_RE.test(text) || LOCAL_REFACTOR_RE.test(text)) return 'code'
  if (RESEARCH_RE.test(text)) return 'research'
  return 'general'
}

/**
 * Classify task difficulty into T1-T4 with structural signals & confidence.
 * @param {{ task: string, tier?: string, domain?: string }} input
 * @returns {{ tier: 'T1'|'T2'|'T3'|'T4', domain: string, score: number, confidence: 'high'|'medium'|'low', reasons: string[], source: 'explicit'|'auto' }}
 */
export function classifyTask(input) {
  const text = String(input?.task ?? '').trim()
  const domain = DOMAINS.includes(input?.domain) ? input.domain : detectDomain(text)

  if (TIERS.includes(input?.tier)) {
    return {
      tier: input.tier,
      domain,
      score: TIERS.indexOf(input.tier) + 1,
      confidence: 'high',
      reasons: [`explicitly requested ${input.tier}`],
      source: 'explicit',
    }
  }

  const reasons = []
  let score = 2 // default baseline: T2 standard

  if (domain === 'review') {
    reasons.push('review/audit intent detected')
    return { tier: 'T4', domain, score: 4, confidence: 'high', reasons, source: 'auto' }
  }

  const hasHard = HARD_RE.test(text)
  const isLocalRefactor = LOCAL_REFACTOR_RE.test(text) && !hasHard
  if (hasHard) {
    score += 1.5
    reasons.push('high-complexity engineering signals matched')
  } else if (isLocalRefactor) {
    reasons.push('scoped local refactor signal matched')
  }

  if (EASY_RE.test(text) || (domain === 'research' && !hasHard)) {
    score -= 1
    reasons.push('lightweight reconnaissance/summary signals matched')
  }
  if (text.length > 1500) {
    score += 0.5
    reasons.push('long detailed specification (>1500 chars)')
  } else if (text.length < 180 && !hasHard && !CODE_RE.test(text) && !isLocalRefactor) {
    score -= 0.5
    reasons.push('short bounded prompt')
  }
  const bulletCount = (text.match(/(?:^|\n)\s*(?:[-*]|\d+\.)\s+/g) || []).length
  if (bulletCount >= 5) {
    score += 0.5
    reasons.push(`multi-requirement checklist (${bulletCount} items)`)
  }
  const uniquePaths = new Set((text.match(FILE_PATH_RE) || []).map(p => p.toLowerCase()))
  if (uniquePaths.size >= 4) {
    score += 0.5
    reasons.push(`multi-file scope (${uniquePaths.size} paths referenced)`)
  }

  let tier = 'T2'
  if (score >= 3) tier = 'T3'
  else if (score <= 1.5) tier = 'T1'

  const distToBoundary = Math.min(Math.abs(score - 1.5), Math.abs(score - 3.0))
  const confidence = distToBoundary >= 0.75 ? 'high' : (distToBoundary >= 0.35 ? 'medium' : 'low')

  if (reasons.length === 0) reasons.push('standard single-scope task baseline')
  return { tier, domain, score, confidence, reasons, source: 'auto' }
}

/**
 * Return the next higher tier for failure escalation, or null when already top-tier.
 * @param {string} tier
 * @returns {'T2'|'T3'|null}
 */
export function nextEscalationTier(tier) {
  if (tier === 'T1') return 'T2'
  if (tier === 'T2') return 'T3'
  return null
}

/**
 * Merge user-configured tier overrides over defaults.
 * @param {Record<string, any>} [override]
 * @returns {typeof DEFAULT_TIER_POLICIES}
 */
export function mergeTierPolicies(override) {
  const merged = {}
  for (const tier of TIERS) {
    const base = DEFAULT_TIER_POLICIES[tier]
    const custom = override && typeof override[tier] === 'object' && override[tier] !== null ? override[tier] : {}
    merged[tier] = {
      ...base,
      ...custom,
      dsh: Array.isArray(custom.dsh) ? custom.dsh : base.dsh.map(x => ({ ...x })),
      cli: Array.isArray(custom.cli) ? custom.cli : base.cli.map(x => ({ ...x })),
    }
  }
  return merged
}

/**
 * Recommend ordered DSH routes for a given tier from a live catalog array
 * (`[{ id: providerId, models: [{ id: modelId, efforts?: string[] }] }]`).
 */
export function recommendCatalogRoutes(catalog, { tier, parentRoute = null, limit = 4 } = {}) {
  if (!Array.isArray(catalog) || catalog.length === 0) return []
  const candidates = []
  for (const prov of catalog) {
    if (!prov?.id || !Array.isArray(prov.models)) continue
    for (const m of prov.models) {
      if (!m?.id) continue
      const score = scoreModelForTier(m.id, tier, parentRoute?.model)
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
