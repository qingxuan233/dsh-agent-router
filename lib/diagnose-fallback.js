/**
 * Limited diagnostics built from the older `getState` endpoint.
 *
 * A link-installed plugin can ship a newer browser bundle while the DSH Host
 * process still runs an older RPC contract. Instead of surfacing a raw
 * `HTTP 404` for `diagnose`, the UI shows this degraded report plus a clear
 * "restart DSH" instruction.
 * @module dsh-agent-router/lib/diagnose-fallback
 */

function check(id, status, message, hint) {
  return { id, status, message, ...(hint ? { hint } : {}) }
}

/**
 * @param {Record<string, any>} state Result of the legacy `getState` RPC.
 * @returns {{
 *   ok: boolean,
 *   status: 'warn',
 *   checks: Array<{ id: string, status: 'ok'|'warn'|'fail', message: string, hint?: string }>,
 *   summary: { ok: number, warn: number, fail: number },
 *   suggestions: string[],
 *   degraded: true,
 * }}
 */
export function buildLegacyDoctorReport(state) {
  const checks = []
  const catalog = Array.isArray(state?.catalog) ? state.catalog : []
  const config = state?.config || {}
  const subagent = state?.subagentModelSelection || {}
  const localClis = state?.localClis && typeof state.localClis === 'object' ? state.localClis : {}

  checks.push(check(
    'host-rpc',
    'warn',
    'The running Host has not loaded the diagnose endpoint (HTTP 404).',
    'Fully quit and relaunch DSH so the Host loads the current RPC contract, then run diagnostics again.',
  ))

  checks.push(check(
    'dsh-catalog',
    catalog.length > 0 ? 'ok' : 'fail',
    catalog.length > 0 ? `${catalog.length} DSH provider(s) reachable.` : 'No DSH LLM providers are registered.',
    catalog.length > 0 ? undefined : 'Register at least one provider in DSH, or use local CLI routes only.',
  ))

  if (subagent.available === false) {
    checks.push(check('subagent-model-selection', 'warn', 'DSH subagent-model-selection is not exposed in this build.'))
  } else if (subagent.enabled === false) {
    checks.push(check('subagent-model-selection', 'warn', 'subagent-model-selection-settings is disabled.', 'Enable it and add tier models to allowedModels.'))
  } else {
    const allowed = Array.isArray(subagent.allowedModels) ? subagent.allowedModels.length : 0
    checks.push(check('subagent-model-selection', 'ok', `Enabled with ${allowed} allowed model(s).`))
  }

  const installed = Object.keys(localClis).filter(name => localClis[name]?.installed)
  checks.push(check(
    'local-clis',
    installed.length > 0 ? 'ok' : 'warn',
    installed.length > 0 ? `Installed: ${installed.join(', ')}.` : 'No supported local agent CLI was found on PATH.',
    installed.length > 0 ? undefined : 'Install claude, codex, gemini, opencode, or antigravity (agy), or keep DSH routes in each tier.',
  ))

  checks.push(check(
    'cli-selection',
    'ok',
    config.cliSelection === 'adaptive'
      ? 'CLI selection is adaptive.'
      : 'CLI selection is static.',
  ))

  checks.push(check(
    'local-models',
    'ok',
    config.allowLocalModels === true
      ? 'Local models are enabled; route details need the full diagnose endpoint.'
      : 'Local/self-hosted models are disabled (default).',
  ))

  checks.push(check(
    'cost-meter',
    'ok',
    state?.costMeter?.available ? 'dsh-cost-meter linked.' : 'dsh-cost-meter is not installed (optional).',
  ))

  const summary = { ok: 0, warn: 0, fail: 0 }
  for (const item of checks) summary[item.status] = (summary[item.status] ?? 0) + 1
  return {
    ok: summary.fail === 0,
    status: 'warn',
    checks,
    summary,
    suggestions: checks.filter(item => item.hint && item.status !== 'ok').map(item => item.hint),
    degraded: true,
  }
}
