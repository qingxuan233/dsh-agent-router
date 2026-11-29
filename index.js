/**
 * Multi-agent orchestration and difficulty-based model router for DeepSeek Harness.
 *
 * This module is intentionally thin: it only declares the plugin surface
 * (`name`, `Config`, `inject`, `apply`). Composition lives in `lib/plugin.js`
 * and the route/catalog/policy/tool/RPC domains in `lib/router/*`.
 *
 * Zero external npm imports by design so `link:` workspace installs resolve cleanly.
 * @module dsh-agent-router
 */

import { Config as RouterConfigSchema } from './lib/config-schema.js'
import { install } from './lib/plugin.js'
import { toLosslessJson } from './lib/router/util.js'

export const name = 'dsh-agent-router'
export const Config = RouterConfigSchema
export const inject = ['tools', 'systemPrompt', 'subagents', 'agents']

export { toLosslessJson }

export function apply(ctx, raw) {
  install(ctx, raw)
}
