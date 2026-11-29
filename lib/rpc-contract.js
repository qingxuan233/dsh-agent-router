/**
 * Single source of truth for the Typert RPC endpoint surface.
 *
 * Consumed by the Host descriptor (`lib/typert.host.js`), the RPC mount
 * (`lib/router/rpc.js`), and the browser client (inlined by
 * `scripts/build-client.mjs`). Add a method to all three by editing this list.
 *
 * @module dsh-agent-router/lib/rpc-contract
 */

export const RPC_ENDPOINTS = Object.freeze([
  'getState',
  'saveConfig',
  'resetConfig',
  'clearCooldowns',
  'testPlan',
  'diagnose',
  'getRunStatus',
  'cancelRun',
  'importLegacyConfig',
  'applyPreset',
  'exportConfig',
  'importConfig',
  'exportMetrics',
  'checkUpdate',
])

/**
 * Stable short hash of the endpoint surface.
 *
 * Both the Host and the browser bundle compute this from the same list, so a
 * running Host that predates a newly added endpoint is detectable at runtime
 * instead of failing with a bare HTTP 404.
 *
 * @param {readonly string[]} [endpoints]
 * @returns {string}
 */
export function contractVersion(endpoints = RPC_ENDPOINTS) {
  const text = [...endpoints].sort().join('|')
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `rpc-${hash.toString(16).padStart(8, '0')}`
}
