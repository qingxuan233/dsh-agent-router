/**
 * Pure error classification for routed executions.
 *
 * A single tier can contain DSH subagents and several local CLIs, each with its
 * own error vocabulary. Instead of treating every failure as retryable, map the
 * message to a small set of categories that drive cooldown, failover, and tier
 * escalation decisions.
 *
 * @module dsh-agent-router/lib/error-classify
 */

export const ERROR_CATEGORIES = Object.freeze([
  'cancelled',
  'auth',
  'invalid_request',
  'context_overflow',
  'rate_limit',
  'timeout',
  'network',
  'model_unavailable',
  'unknown',
])

const RULES = [
  {
    category: 'cancelled',
    retryable: false,
    cooldown: false,
    escalate: false,
    pattern: /cancel(?:l)?ed|abort(?:ed)?|interrupt|SIGINT|SIGTERM|user (?:rejected|denied|stopped)|operation was cancelled|context canceled/i,
  },
  {
    category: 'auth',
    retryable: false,
    cooldown: false,
    escalate: false,
    pattern: /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid api key|api key (?:is )?(?:missing|invalid)|authentication|not logged in|login required|permission denied|no credentials|missing credentials/i,
  },
  {
    category: 'invalid_request',
    retryable: false,
    cooldown: false,
    escalate: false,
    pattern: /\b400\b|\b422\b|invalid[_ ]?(?:request|argument|parameter|value)|bad request|unknown (?:model|option|flag|argument)|unrecognized (?:option|argument)|validation (?:error|failed)|unsupported (?:option|argument|parameter)/i,
  },
  {
    category: 'context_overflow',
    retryable: true,
    cooldown: false,
    escalate: true,
    pattern: /context (?:length|window)|maximum context|too many tokens|token limit|prompt is too long|exceeds? .*context|input is too long/i,
  },
  {
    category: 'rate_limit',
    retryable: true,
    cooldown: true,
    escalate: true,
    pattern: /\b429\b|rate limit|too many requests|quota exceeded|overloaded|capacity/i,
  },
  {
    category: 'timeout',
    retryable: true,
    cooldown: true,
    escalate: true,
    pattern: /timed out|timeout|ETIMEDOUT/i,
  },
  {
    category: 'model_unavailable',
    retryable: true,
    cooldown: true,
    escalate: true,
    pattern: /model .*(?:not found|unavailable|does not exist|not supported)|no such model|unsupported model|decommissioned/i,
  },
  {
    category: 'network',
    retryable: true,
    cooldown: true,
    escalate: true,
    pattern: /ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|network|socket hang up|fetch failed|\b50[0234]\b|service unavailable|bad gateway|gateway timeout|internal server error|connection (?:reset|refused|closed)/i,
  },
]

const HINTS = {
  cancelled: 'The run was cancelled; no retry or escalation is needed.',
  auth: 'Check provider credentials or CLI login before dispatching again.',
  invalid_request: 'Fix the request arguments or model id; retrying with the same input will not help.',
  context_overflow: 'Use a longer-context model or a local CLI for this task.',
  rate_limit: 'The provider is rate limited; the route is cooling down before retry.',
  timeout: 'The run timed out; the route is cooling down before retry.',
  network: 'A transient network/proxy error occurred; the route is cooling down before retry.',
  model_unavailable: 'The selected model is unavailable; another candidate will be tried.',
  unknown: 'Unclassified failure; the route is cooling down conservatively.',
}

const DEFAULTS = {
  unknown: { retryable: true, cooldown: true, escalate: true },
}

/**
 * @param {unknown} input Error object, message, or CLI result payload.
 * @returns {{
 *   category: string,
 *   retryable: boolean,
 *   cooldown: boolean,
 *   escalate: boolean,
 *   userHint: string,
 *   message: string,
 * }}
 */
export function classifyError(input) {
  const message = describeError(input)
  for (const rule of RULES) {
    if (rule.pattern.test(message)) {
      return {
        category: rule.category,
        retryable: rule.retryable,
        cooldown: rule.cooldown,
        escalate: rule.escalate,
        userHint: HINTS[rule.category],
        message,
      }
    }
  }
  const fallback = DEFAULTS.unknown
  return {
    category: 'unknown',
    retryable: fallback.retryable,
    cooldown: fallback.cooldown,
    escalate: fallback.escalate,
    userHint: HINTS.unknown,
    message,
  }
}

/**
 * Escalate a tier only when at least one failure was not explicitly
 * non-escalatable (auth / bad request / cancellation).
 * @param {Array<{ escalate?: boolean }>} attempts
 */
export function shouldEscalateAfter(attempts) {
  if (!Array.isArray(attempts) || attempts.length === 0) return true
  return attempts.some(attempt => attempt?.escalate !== false)
}

function describeError(input) {
  if (input === null || input === undefined) return ''
  if (typeof input === 'string') return input
  if (input instanceof Error) return input.message || String(input)
  if (typeof input === 'object') {
    const parts = [input.error, input.message, input.stderrTail]
      .filter(part => typeof part === 'string' && part.trim())
    if (parts.length > 0) return parts.join(' | ')
    try {
      return JSON.stringify(input)
    } catch {
      return String(input)
    }
  }
  return String(input)
}
