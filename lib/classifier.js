/**
 * Task difficulty classifier (T1-T4) and default multi-agent routing policies.
 * @module dsh-agent-router/lib/classifier
 */

export const TIERS = ['T1', 'T2', 'T3', 'T4']
export const DOMAINS = ['general', 'code', 'research', 'review']

/**
 * Default ordered candidate chains per difficulty tier.
 * DSH routes are validated dynamically against live `ctx.llm` providers and the
 * calling Session's allowlist; CLI routes are filtered by detected local CLIs.
 */
export const DEFAULT_TIER_POLICIES = {
  T1: {
    label: 'Light / Reconnaissance',
    description: 'Search, file scanning, log summary, format conversion, simple Q&A',
    preferBackend: 'dsh',
    escalateTo: 'T2',
    dsh: [
      { provider: 'open-design', model: 'deepseek-v4.1-flash-eco', reasoningEffort: 'low', note: 'Lowest cost fast eco model' },
      { provider: 'open-design', model: 'glm-5.3-flash', note: 'Fast general flash model' },
      { provider: 'open-design', model: 'mimo-v2.6-flash', note: 'Alternative flash executor' },
      { provider: 'open-design-2', model: 'deepseek-v4.1-flash-eco', reasoningEffort: 'low', note: 'Secondary eco pool' },
      { provider: 'gemini', model: 'gemini-3.8-flash-low', note: 'Local Gemini flash low' },
    ],
    cli: [
      { backend: 'gemini', model: 'flash', note: 'Fast Gemini CLI flash' },
      { backend: 'claude', model: 'haiku', effort: 'low', note: 'Fast Claude Haiku' },
      { backend: 'opencode', note: 'OpenCode default lightweight run' },
    ],
  },
  T2: {
    label: 'Standard / Execution',
    description: 'Scoped implementation, unit tests, normal bug fixes, scripts',
    preferBackend: 'dsh',
    escalateTo: 'T3',
    dsh: [
      { provider: 'open-design', model: 'kimi-k2.7-code', note: 'Coding-specialized standard model' },
      { provider: 'open-design', model: 'deepseek-v4.1-flash', reasoningEffort: 'high', note: 'Balanced reasoning flash' },
      { provider: 'open-design-2', model: 'kimi-k2.7-code', note: 'Secondary coding pool' },
      { provider: 'open-design-2', model: 'deepseek-v4.1-flash', reasoningEffort: 'high', note: 'Secondary balanced flash' },
      { provider: 'gemini', model: 'gemini-3.8-flash-high', note: 'Local Gemini flash high' },
    ],
    cli: [
      { backend: 'codex', note: 'Codex CLI autonomous coding' },
      { backend: 'opencode', note: 'OpenCode CLI coding' },
      { backend: 'claude', model: 'sonnet', effort: 'medium', note: 'Claude Sonnet standard' },
      { backend: 'gemini', model: 'pro', note: 'Gemini Pro CLI' },
    ],
  },
  T3: {
    label: 'Hard / Architecture & Deep Debug',
    description: 'Cross-module refactor, architecture design, reverse engineering, complex bugs',
    preferBackend: 'auto',
    escalateTo: null,
    dsh: [
      { provider: 'gemini', model: 'gemini-4-hydrogen-high', note: 'Frontier reasoning & coding' },
      { provider: 'open-design', model: 'deepseek-v4-pro', reasoningEffort: 'high', note: 'DeepSeek flagship Pro' },
      { provider: 'open-design-2', model: 'mimo-v2.6-pro', note: 'Pro fallback' },
    ],
    cli: [
      { backend: 'claude', model: 'opus', effort: 'high', note: 'Claude Opus deep reasoning' },
      { backend: 'codex', note: 'Codex CLI deep execution' },
      { backend: 'gemini', model: 'pro', note: 'Gemini Pro CLI' },
      { backend: 'opencode', note: 'OpenCode CLI' },
    ],
  },
  T4: {
    label: 'Review / Cross-Model Audit',
    description: 'Code review, security audit, verification, second opinion from heterogeneous family',
    preferBackend: 'cli',
    escalateTo: null,
    dsh: [
      { provider: 'gemini', model: 'gemini-4-hydrogen-high', note: 'Heterogeneous frontier reviewer' },
      { provider: 'open-design', model: 'deepseek-v4-pro', reasoningEffort: 'high', note: 'Flagship reviewer' },
    ],
    cli: [
      { backend: 'claude', model: 'opus', effort: 'high', note: 'Claude Opus independent review' },
      { backend: 'codex', note: 'Codex CLI read-only review' },
      { backend: 'gemini', model: 'pro', note: 'Gemini Pro cross-family review' },
      { backend: 'opencode', note: 'OpenCode independent review' },
    ],
  },
}

const REVIEW_RE = /\b(review|audit|critique|verify|inspect|second opinion|security check|diff check)\b|代码审查|评审|复核|审计|验收|挑刺|第二意见|交叉验证/iu
const RESEARCH_RE = /\b(search|summarize|summary|extract|scan|grep|find|list|overview|explain|translate|read)\b|搜索|检索|查找|总结|摘要|梳理|扫描|翻译|整理|统计/iu
const CODE_RE = /\b(implement|fix|bug|test|refactor|write|build|create|patch|script|endpoint|plugin|module|migrate)\b|实现|修复|编写|测试|重构|开发|脚本|接口|插件|模块|迁移|调试/iu
const HARD_RE = /\b(architect|architecture|cross[-\s]?module|concurrency|race condition|deadlock|reverse|deobfuscate|security|vulnerability|root cause|distributed|kernel|compiler|migration plan|deep debug)\b|架构|跨模块|重构|并发|竞态|死锁|逆向|混淆|安全|漏洞|根因|疑难|复杂|全链路|迁移方案/iu
const EASY_RE = /\b(typo|rename|format|lint|readme|comment|docstring|list files|count|simple|quick|trivial|one[-\s]?liner)\b|拼写|重命名|格式化|注释|简单|快速|列出|统计行数|摘要|翻译/iu

/**
 * Detect domain from task text when omitted.
 * @param {string} text
 * @returns {'general'|'code'|'research'|'review'}
 */
export function detectDomain(text) {
  if (REVIEW_RE.test(text)) return 'review'
  if (CODE_RE.test(text)) return 'code'
  if (RESEARCH_RE.test(text)) return 'research'
  return 'general'
}

/**
 * Classify task difficulty into T1-T4.
 * @param {{ task: string, tier?: string, domain?: string }} input
 * @returns {{ tier: 'T1'|'T2'|'T3'|'T4', domain: string, score: number, reasons: string[], source: 'explicit'|'auto' }}
 */
export function classifyTask(input) {
  const text = String(input?.task ?? '').trim()
  const domain = DOMAINS.includes(input?.domain) ? input.domain : detectDomain(text)

  if (TIERS.includes(input?.tier)) {
    return {
      tier: input.tier,
      domain,
      score: TIERS.indexOf(input.tier) + 1,
      reasons: [`explicitly requested ${input.tier}`],
      source: 'explicit',
    }
  }

  const reasons = []
  let score = 2 // default baseline: T2 standard

  if (domain === 'review') {
    reasons.push('review/audit intent detected')
    return { tier: 'T4', domain, score: 4, reasons, source: 'auto' }
  }

  if (HARD_RE.test(text)) {
    score += 1.5
    reasons.push('high-complexity engineering signals matched')
  }
  if (EASY_RE.test(text) || (domain === 'research' && !HARD_RE.test(text))) {
    score -= 1
    reasons.push('lightweight reconnaissance/summary signals matched')
  }
  if (text.length > 1500) {
    score += 0.5
    reasons.push('long detailed specification (>1500 chars)')
  } else if (text.length < 180 && !HARD_RE.test(text) && !CODE_RE.test(text)) {
    score -= 0.5
    reasons.push('short bounded prompt')
  }
  const bulletCount = (text.match(/(?:^|\n)\s*(?:[-*]|\d+\.)\s+/g) || []).length
  if (bulletCount >= 5) {
    score += 0.5
    reasons.push(`multi-requirement checklist (${bulletCount} items)`)
  }

  let tier = 'T2'
  if (score >= 3) tier = 'T3'
  else if (score <= 1.5) tier = 'T1'

  if (reasons.length === 0) reasons.push('standard single-scope task baseline')
  return { tier, domain, score, reasons, source: 'auto' }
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
