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
  'cancelRun',
  'importLegacyConfig',
])
