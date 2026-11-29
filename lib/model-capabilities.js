/**
 * Lightweight model capability metadata and task requirement inference.
 *
 * Capabilities are best-effort: unknown models are never excluded, only sorted
 * after known-compatible candidates. This keeps new models usable without a
 * network probe or a manual capability registry.
 *
 * @module dsh-agent-router/lib/model-capabilities
 */

const KNOWN_PATTERNS = [
  {
    pattern: /gemini-(?:3\.[5-9]|4)|gemini-pro|gemini-flash/i,
    capabilities: { contextWindow: 1_000_000, tools: true, vision: true, structured: true },
  },
  {
    pattern: /claude-(?:opus|sonnet|haiku)|anthropic\/claude/i,
    capabilities: { contextWindow: 200_000, tools: true, vision: true, structured: true },
  },
  {
    pattern: /deepseek-(?:reasoner|chat|v4)|deepseek-account/i,
    capabilities: { contextWindow: 128_000, tools: true, vision: false, structured: true },
  },
  {
    pattern: /(?:gpt-4o|gpt-4\.1|o3|o4)/i,
    capabilities: { contextWindow: 128_000, tools: true, vision: true, structured: true },
  },
  {
    pattern: /(?:kimi|glm|mimo|qwen|llama|mistral|yi-)/i,
    capabilities: { contextWindow: 128_000, tools: true, vision: false, structured: false },
  },
]

const UNKNOWN_CAPABILITIES = Object.freeze({
  contextWindow: null,
  tools: null,
  vision: null,
  structured: null,
  known: false,
})

/** CLI agents run a full agent loop with its own context management. */
const CLI_CAPABILITIES = Object.freeze({
  contextWindow: null,
  tools: true,
  vision: null,
  structured: null,
  known: false,
})

/**
 * @param {string} provider
 * @param {string} model
 */
export function lookupCapabilities(provider, model) {
  const key = `${provider || ''}/${model || ''}`
  if (!model) return { ...UNKNOWN_CAPABILITIES }
  for (const entry of KNOWN_PATTERNS) {
    if (entry.pattern.test(key)) {
      return { ...entry.capabilities, known: true }
    }
  }
  return { ...UNKNOWN_CAPABILITIES }
}

/**
 * Infer coarse requirements from a task description.
 * @param {string} task
 */
export function inferTaskRequirements(task) {
  const text = String(task || '')
  return {
    estimatedTokens: Math.ceil(text.length / 4),
    needsVision: /(image|screenshot|picture|diagram|ocr|vision|截图|图片|图像|视觉|看图)/i.test(text),
    needsStructured: /(json|yaml|schema|structured output|表格|csv)/i.test(text),
    needsLongContext: /(long context|whole repo|entire repo|entire codebase|full codebase|全文|整个仓库|全仓库)/i.test(text),
  }
}

function capabilitiesFor(candidate) {
  if (candidate.kind === 'cli') return CLI_CAPABILITIES
  return lookupCapabilities(candidate.provider, candidate.model)
}

/**
 * Reorder candidates so known-compatible routes come first, unknown routes next,
 * and known-insufficient routes last. Order within each bucket is preserved.
 *
 * @param {Array<Record<string, any>>} candidates
 * @param {ReturnType<typeof inferTaskRequirements>} requirements
 * @returns {{ candidates: any[], notes: string[] }}
 */
export function applyCapabilityPolicy(candidates, requirements) {
  if (!Array.isArray(candidates) || candidates.length <= 1 || !requirements) {
    return { candidates: Array.isArray(candidates) ? candidates.slice() : [], notes: [] }
  }
  const hasRequirements = requirements.needsVision || requirements.needsStructured || requirements.needsLongContext
  if (!hasRequirements) {
    return { candidates: candidates.slice(), notes: [] }
  }

  const notes = []
  const scored = candidates.map((candidate, index) => {
    const caps = capabilitiesFor(candidate)
    let bucket = 2
    let reason = ''
    if (requirements.needsVision) {
      if (caps.vision === false) {
        bucket = 0
        reason = 'no vision support'
      } else if (caps.vision === true) {
        bucket = 3
      }
    }
    if (requirements.needsStructured && caps.structured === false && bucket > 1) {
      bucket = 1
      reason = 'no structured-output support'
    }
    const neededTokens = Math.max(
      requirements.estimatedTokens,
      requirements.needsLongContext ? 200_000 : 0,
    )
    if (caps.contextWindow !== null && caps.contextWindow < neededTokens && bucket > 1) {
      bucket = 1
      reason = `context window ${caps.contextWindow} < ${neededTokens} tokens`
    }
    if (bucket <= 1 && reason) {
      notes.push(`capability: ${candidate.key || `${candidate.provider}/${candidate.model}`} demoted (${reason})`)
    }
    return { candidate, bucket, index, caps }
  })

  scored.sort((a, b) => (b.bucket - a.bucket) || (a.index - b.index))
  return { candidates: scored.map(entry => entry.candidate), notes }
}
