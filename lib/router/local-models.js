/**
 * Opt-in local/self-hosted model discovery.
 *
 * The router never proxies models or stores provider credentials: it only adds
 * providers that are already registered in DSH `ctx.llm` and look local
 * (Ollama, LM Studio, vLLM, llama.cpp, …) when the user explicitly enables them.
 * @module dsh-agent-router/lib/router/local-models
 */

import { scoreModelForTier } from '../model-score.js'

/** Provider-id / name keywords that identify a local OpenAI-compatible runtime. */
const LOCAL_PROVIDER_KEYWORDS = Object.freeze([
  'ollama',
  'lmstudio',
  'lm-studio',
  'lm_studio',
  'vllm',
  'llamacpp',
  'llama.cpp',
  'llama-cpp',
  'llama_cpp',
  'llama',
  'sglang',
  'text-generation-webui',
  'oobabooga',
  'kobold',
  'koboldcpp',
  'tabby',
  'tabbyapi',
  'jan',
  'mlx',
  'local',
])

const LOCAL_HOST_RE = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/

function providerHaystack(id, info) {
  const fields = [
    id,
    info?.id,
    info?.name,
    info?.baseURL,
    info?.baseUrl,
    info?.endpoint,
    info?.config?.baseURL,
    info?.config?.baseUrl,
    info?.config?.endpoint,
  ]
  return fields.filter(v => typeof v === 'string' && v).join(' ').toLowerCase()
}

/**
 * Whether a DSH provider looks like a local / self-hosted model runtime.
 * @param {string} id
 * @param {any} [info]
 */
export function isLocalProviderId(id, info) {
  const hay = providerHaystack(id, info)
  if (!hay) return false
  if (LOCAL_HOST_RE.test(hay)) return true
  return LOCAL_PROVIDER_KEYWORDS.some(keyword => hay.includes(keyword))
}

function providerMatchesConfig(id, configured) {
  if (configured.length === 0) return null
  const lower = id.toLowerCase()
  return configured.some(entry => entry.toLowerCase() === lower) || null
}

/**
 * List provider ids that should be treated as local models.
 * @param {{ available: boolean, providers: Map<string, { info?: any, models?: Set<string>|null }> }} catalog
 * @param {string[]} [configured] Explicit provider ids; empty means auto-detect.
 * @returns {string[]}
 */
export function listLocalProviderIds(catalog, configured = []) {
  if (!catalog?.available || !(catalog.providers instanceof Map)) return []
  const out = []
  for (const [id, entry] of catalog.providers) {
    if (configured.length > 0) {
      if (providerMatchesConfig(id, configured)) out.push(id)
      continue
    }
    if (isLocalProviderId(id, entry?.info)) out.push(id)
  }
  return out
}

/**
 * Build ordered DSH candidate routes for the user's local providers.
 * Only models already enumerable from the live catalog are returned.
 * @param {{ available: boolean, providers: Map<string, { info?: any, models?: Set<string>|null }> }} catalog
 * @param {{ configured?: string[], tier?: string, band?: string, limit?: number }} [options]
 * @returns {{ kind: 'dsh', provider: string, model: string, note: string }[]}
 */
export function resolveLocalModelRoutes(catalog, { configured = [], tier = 'T2', band, limit = 3 } = {}) {
  if (!catalog?.available || !(catalog.providers instanceof Map)) return []
  const routes = []
  for (const [id, entry] of catalog.providers) {
    if (configured.length > 0) {
      if (!providerMatchesConfig(id, configured)) continue
    } else if (!isLocalProviderId(id, entry?.info)) {
      continue
    }
    const models = entry?.models
    if (!(models instanceof Set) || models.size === 0) continue
    const scored = []
    for (const model of models) {
      const score = scoreModelForTier(model, band || tier)
      if (score <= -50) continue
      scored.push({ model, score })
    }
    scored.sort((a, b) => b.score - a.score)
    for (const item of scored.slice(0, 2)) {
      routes.push({
        kind: 'dsh',
        provider: id,
        model: item.model,
        note: 'Local model (opt-in)',
      })
      if (routes.length >= limit) return routes
    }
  }
  return routes
}
