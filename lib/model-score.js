/**
 * Model suitability scoring shared by the Host router and the Browser auto-match UI.
 * Pure functions only, so the client build can inline this module verbatim.
 * @module dsh-agent-router/lib/model-score
 */

/**
 * Classify a model ID into a coarse family for heterogeneity checks.
 * @param {string} modelId
 */
export function modelFamilyOf(modelId) {
  const m = String(modelId || '').toLowerCase()
  if (m.includes('deepseek')) return 'deepseek'
  if (m.includes('claude')) return 'claude'
  if (m.includes('gemini')) return 'gemini'
  if (m.includes('gpt') || m.includes('codex') || /^o[134]/.test(m)) return 'openai'
  if (m.includes('kimi') || m.includes('moonshot')) return 'moonshot'
  if (m.includes('glm')) return 'zhipu'
  if (m.includes('qwen')) return 'qwen'
  if (m.includes('mimo')) return 'mimo'
  return m.split(/[-_/]/)[0] || 'other'
}

/**
 * Score a live DSH model ID for suitability in a tier.
 * Accepts either a canonical T1-T4 key or a capability band
 * (`light`/`standard`/`heavy`/`review`), so custom tier ids work unchanged.
 * Enables zero-config out-of-the-box routing on any user's `ctx.llm` catalog.
 * @param {string} modelId
 * @param {'T1'|'T2'|'T3'|'T4'|'light'|'standard'|'heavy'|'review'} tier
 * @param {string|null} [parentModel]
 */
export function scoreModelForTier(modelId, tier, parentModel = null) {
  const m = String(modelId || '').toLowerCase()
  if (/image|tts|whisper|embedding|moderation/.test(m)) return -100
  const isLight = /flash|eco|mini|lite|nano|haiku|fast|small|low\b/.test(m)
  const isCoding = /code|coder|codex|sonnet|chat|medium|dev/.test(m)
  const isHeavy = /pro\b|opus|reasoner|thinking|xhigh|high\b|max\b|r1\b|o3\b|orchestrator|hydrogen/.test(m)
  const band = tier === 'T1' || tier === 'light'
    ? 'light'
    : (tier === 'T3' || tier === 'heavy'
      ? 'heavy'
      : (tier === 'T4' || tier === 'review' ? 'review' : 'standard'))
  let score = 0
  if (band === 'light') {
    if (isLight) score += 30
    if (/eco|lite|mini|haiku|low\b/.test(m)) score += 10
    if (m === 'deepseek-chat') score += 20
    if (isHeavy) score -= 25
  } else if (band === 'standard') {
    if (isCoding) score += 25
    if (isLight && !/lite|nano|low\b/.test(m)) score += 10
    if (m === 'deepseek-chat') score += 20
    if (/xhigh|opus/.test(m)) score -= 10
  } else if (band === 'heavy') {
    if (isHeavy) score += 30
    if (isLight && !/high/.test(m)) score -= 20
  } else if (band === 'review') {
    if (isHeavy) score += 25
    if (isCoding) score += 10
    if (parentModel && modelFamilyOf(modelId) !== modelFamilyOf(parentModel)) score += 20
    if (isLight && !/high/.test(m)) score -= 15
  }
  return score
}
