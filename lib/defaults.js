/**
 * Single source of truth for default routing policies.
 * Imported by the classifier, Config schema, and runtime normalizer.
 * Pure data only: no imports, so any layer can depend on it safely.
 * @module dsh-agent-router/lib/defaults
 */

/** Current persisted config schema version (bump when a migration is required). */
export const CONFIG_VERSION = 1

/** Default scalar routing policy values. */
export const DEFAULT_ROUTING_CONFIG = Object.freeze({
  configVersion: CONFIG_VERSION,
  preferBackend: 'auto',
  autoEscalate: true,
  budgetGuard: true,
  peakAvoidance: false,
  adaptiveRanking: true,
  defaultBackground: false,
  useNativeJobs: true,
  cliSelection: 'static',
  allowLocalModels: false,
  localProviders: Object.freeze([]),
})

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
      { provider: 'deepseek-account', model: 'deepseek-chat', note: 'Official DeepSeek fast chat model' },
      { provider: 'deepseek', model: 'deepseek-chat', note: 'DeepSeek API chat model' },
      { provider: 'open-design', model: 'deepseek-v4.1-flash-eco', reasoningEffort: 'low', note: 'Lowest cost fast eco model' },
      { provider: 'open-design', model: 'glm-5.3-flash', note: 'Fast general flash model' },
      { provider: 'open-design', model: 'mimo-v2.6-flash', note: 'Alternative flash executor' },
      { provider: 'gemini', model: 'gemini-3.5-flash-lite', note: 'Fast Gemini flash lite' },
      { provider: 'gemini', model: 'gemini-3.8-flash-low', note: 'Fast Gemini flash low' },
    ],
    cli: [
      { backend: 'gemini', model: 'flash', note: 'Fast Gemini CLI flash' },
      { backend: 'antigravity', note: 'Antigravity CLI quick task' },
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
      { provider: 'deepseek-account', model: 'deepseek-chat', note: 'Official DeepSeek standard executor' },
      { provider: 'deepseek', model: 'deepseek-chat', note: 'DeepSeek API standard executor' },
      { provider: 'open-design', model: 'kimi-k2.7-code', note: 'Coding-specialized standard model' },
      { provider: 'open-design', model: 'deepseek-v4.1-flash', reasoningEffort: 'high', note: 'Balanced reasoning flash' },
      { provider: 'gemini', model: 'gemini-3.8-flash-high', note: 'Balanced Gemini flash high' },
      { provider: 'gemini', model: 'claude-sonnet-4-6', note: 'Claude Sonnet standard coding' },
    ],
    cli: [
      { backend: 'codex', note: 'Codex CLI autonomous coding' },
      { backend: 'antigravity', note: 'Antigravity CLI coding' },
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
      { provider: 'deepseek-account', model: 'deepseek-reasoner', note: 'Official DeepSeek flagship reasoner' },
      { provider: 'deepseek', model: 'deepseek-reasoner', note: 'DeepSeek API flagship reasoner' },
      { provider: 'gemini', model: 'gemini-4-hydrogen-high', note: 'Frontier reasoning & coding' },
      { provider: 'open-design', model: 'deepseek-v4-pro', reasoningEffort: 'high', note: 'DeepSeek flagship Pro' },
      { provider: 'open-design-2', model: 'mimo-v2.6-pro', note: 'Pro fallback' },
    ],
    cli: [
      { backend: 'claude', model: 'opus', effort: 'high', note: 'Claude Opus deep reasoning' },
      { backend: 'antigravity', note: 'Antigravity CLI deep execution' },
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
      { provider: 'deepseek-account', model: 'deepseek-reasoner', note: 'DeepSeek independent reviewer' },
      { provider: 'deepseek', model: 'deepseek-reasoner', note: 'DeepSeek API reviewer' },
      { provider: 'gemini', model: 'gemini-4-hydrogen-high', note: 'Heterogeneous frontier reviewer' },
      { provider: 'open-design', model: 'deepseek-v4-pro', reasoningEffort: 'high', note: 'Flagship reviewer' },
    ],
    cli: [
      { backend: 'claude', model: 'opus', effort: 'high', note: 'Claude Opus independent review' },
      { backend: 'antigravity', note: 'Antigravity CLI independent review' },
      { backend: 'codex', note: 'Codex CLI read-only review' },
      { backend: 'gemini', model: 'pro', note: 'Gemini Pro cross-family review' },
      { backend: 'opencode', note: 'OpenCode independent review' },
    ],
  },
}
