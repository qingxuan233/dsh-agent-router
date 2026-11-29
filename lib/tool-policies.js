/**
 * Declarative per-tier tool policies.
 *
 * DSH's subagent API rejects per-child `toolFilter`/`persona` and requires an
 * Agent Preset instead, so this module records the declared policy, validates
 * it without prototype pollution, and reports whether the running host can
 * actually enforce it. It never pretends a policy is active when it is not.
 *
 * @module dsh-agent-router/lib/tool-policies
 */

import { normalizeToolPolicy } from './tier-presets.js'

export { normalizeToolPolicy }

/**
 * Whether this DSH build can restrict a spawned subagent's tool set.
 * @param {any} ctx
 */
export function detectToolPolicySupport(ctx) {
  if (typeof ctx?.subagents?.applyToolPolicy === 'function') {
    return { supported: true, reason: 'ctx.subagents.applyToolPolicy is available' }
  }
  return {
    supported: false,
    reason: 'DSH subagent API rejects per-child toolFilter; declare the tools in an Agent Preset and select it with agentPreset',
  }
}

/**
 * Describe the enforcement state for one tier's declared policy.
 * @param {any} ctx
 * @param {Record<string, any> | undefined} tierEntry
 * @returns {{ declared: boolean, enforced: boolean, policy?: object, reason?: string }}
 */
export function describeTierToolPolicy(ctx, tierEntry) {
  const policy = normalizeToolPolicy(tierEntry?.toolPolicies)
  if (!policy) return { declared: false, enforced: false }
  const support = detectToolPolicySupport(ctx)
  return {
    declared: true,
    enforced: support.supported,
    policy,
    reason: support.reason,
  }
}
