/**
 * Read-only environment diagnostics for the router UI, `router_status doctor`,
 * and troubleshooting docs. Never mutates config, the ledger, or DSH state.
 * @module dsh-agent-router/lib/router/doctor
 */

import { readFileSync } from 'node:fs'

import { SUPPORTED_CLIS, discoverCliModels, probeLocalClis } from '../cli-runners.js'
import { readCostMeterSnapshot } from '../integrations.js'
import { inspectMount } from '../profile-mount.js'
import { detectToolPolicySupport } from '../tool-policies.js'
import { discoverLiveDshCatalog, readSubagentModelSelectionStatus } from './catalog.js'
import { listLocalProviderIds, resolveLocalModelRoutes } from './local-models.js'

function summarize(checks) {
  const summary = { ok: 0, warn: 0, fail: 0 }
  for (const check of checks) summary[check.status] = (summary[check.status] ?? 0) + 1
  return summary
}

/**
 * Build a structured diagnostics report.
 * @param {{
 *   ctx: any,
 *   cfg: Record<string, any>,
 *   store: import('../ledger.js').RouterStore,
 *   queue: import('../job-runner.js').RouterJobRunner,
 * }} runtime
 * @returns {Promise<{
 *   ok: boolean,
 *   status: 'ok'|'warn'|'fail',
 *   checks: Array<{ id: string, status: 'ok'|'warn'|'fail'|'info', message: string, hint?: string }>,
 *   summary: { ok: number, warn: number, fail: number },
 *   suggestions: string[],
 * }>}
 */
export async function buildDoctorReport({ ctx, cfg, store, queue }) {
  const checks = []
  const push = (id, status, message, hint) => {
    checks.push({ id, status, message, ...(hint ? { hint } : {}) })
  }

  // 1. DSH native LLM catalog
  const catalog = await discoverLiveDshCatalog(ctx)
  const providerCount = catalog.available ? catalog.providers.size : 0
  if (!catalog.available) {
    push('dsh-catalog', 'fail', 'ctx.llm is unavailable; DSH native routes cannot be planned.', 'Run inside DSH and restart after installing or upgrading this plugin.')
  } else if (providerCount === 0) {
    push('dsh-catalog', 'fail', 'No DSH LLM providers are registered.', 'Register at least one provider in DSH, or use local CLI routes only.')
  } else {
    push('dsh-catalog', 'ok', `${providerCount} DSH provider(s) reachable.`)
  }

  // 2. subagent-model-selection (required for native subagents to switch models)
  const selection = readSubagentModelSelectionStatus(ctx)
  if (!selection.available) {
    push('subagent-model-selection', 'warn', 'DSH subagent-model-selection is not exposed in this build.', 'Native subagents will follow the parent route; external CLIs are unaffected.')
  } else if (!selection.enabled) {
    push('subagent-model-selection', 'warn', 'subagent-model-selection-settings is disabled.', 'Enable it and add tier models to allowedModels so native subagents can switch models.')
  } else {
    push('subagent-model-selection', 'ok', `Enabled with ${selection.allowedModels.length} allowed model(s).`)
  }

  // 3. Local agent CLIs
  const localClis = probeLocalClis()
  const installed = SUPPORTED_CLIS.filter(name => localClis[name]?.installed)
  if (installed.length === 0) {
    push('local-clis', 'warn', 'No supported local agent CLI was found on PATH.', 'Install claude, codex, gemini, opencode, or antigravity (agy), or keep DSH routes in each tier.')
  } else {
    const cliModels = discoverCliModels()
    const defaults = installed
      .map(name => (cliModels[name]?.defaultModel ? `${name} (${cliModels[name].defaultModel})` : name))
      .join(', ')
    push('local-clis', 'ok', `Installed: ${defaults}.`)
  }

  // 4. CLI selection strategy
  if (cfg.cliSelection === 'adaptive') {
    push('cli-selection', 'ok', 'CLI selection is adaptive: installed CLIs are auto-added and re-ranked by recent metrics.')
  } else {
    push('cli-selection', 'ok', 'CLI selection is static: each tier uses exactly its configured CLI chain.', 'Set cliSelection to "adaptive" to auto-include installed CLIs and use EWMA history.')
  }

  // 5. Opt-in local models
  const configuredProviders = Array.isArray(cfg.localProviders) ? cfg.localProviders : []
  if (!cfg.allowLocalModels) {
    push('local-models', 'ok', 'Local/self-hosted models are disabled (default).', 'Enable allowLocalModels to include Ollama, LM Studio, vLLM, and similar DSH providers.')
  } else {
    const detected = listLocalProviderIds(catalog, configuredProviders)
    const routes = resolveLocalModelRoutes(catalog, { configured: configuredProviders, tier: 'T2', limit: 5 })
    if (routes.length === 0) {
      push('local-models', 'warn', `Local models enabled, but no enumerable local provider/model was found${detected.length ? ` (providers: ${detected.join(', ')})` : ''}.`, 'Register a local OpenAI-compatible provider in DSH, or list its provider id in localProviders.')
    } else {
      push('local-models', 'ok', `Local routes available: ${routes.map(r => `${r.provider}/${r.model}`).join(', ')}.`)
    }
  }

  // 6. Native background jobs
  const hasNativeJobs = Boolean(ctx.get?.('jobs'))
  if (cfg.useNativeJobs && !hasNativeJobs) {
    push('native-jobs', 'warn', 'useNativeJobs is enabled but ctx.jobs is unavailable; the built-in queue is used.', 'Disable useNativeJobs to silence this, or upgrade DSH to a build that exposes ctx.jobs.')
  } else {
    push('native-jobs', 'ok', hasNativeJobs ? 'DSH native job registry detected.' : 'Using the built-in bounded background queue.')
  }

  // 7. Optional dsh-cost-meter link
  const costMeter = await readCostMeterSnapshot(ctx)
  push(
    'cost-meter',
    'ok',
    costMeter.available
      ? `dsh-cost-meter linked${costMeter.budget?.enabled ? ' with budget limits' : ''}.`
      : 'dsh-cost-meter is not installed (optional).',
  )

  // 8. Ledger & cooldowns
  const stats = store.stats()
  const cooldowns = store.activeCooldowns()
  push('ledger', 'ok', `Ledger: ${store.filePath} · ${stats.total} run(s) · ${cooldowns.length} cooldown(s).`)

  // 9. Install mount mode (standard bundle vs hand-written insert)
  let mount = null
  try {
    mount = inspectMount()
  } catch (error) {
    mount = { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
  }
  if (mount && (mount.state === 'manual' || mount.state === 'duplicate')) {
    const location = mount.profileDir || mount.files?.homePatch || 'unknown profile'
    push(
      'mount',
      'warn',
      `Non-standard ${mount.state} mount detected in ${location}.`,
      Array.isArray(mount.guidance) && mount.guidance.length > 0
        ? mount.guidance.join(' ')
        : 'Remove the hand-written - insert: block, run npm run profile:repair, and restart DSH.',
    )
  } else if (!mount || mount.state === 'unknown') {
    push(
      'mount',
      'info',
      mount?.reason || 'Mount state is unknown (plugin is not installed in a profile, or the profile is ambiguous).',
      Array.isArray(mount?.guidance) && mount.guidance.length > 0 ? mount.guidance.join(' ') : undefined,
    )
  } else {
    push('mount', 'ok', `Standard bundle install detected${mount.profile ? ` (${mount.profile})` : ''}.`)
  }

  // 10. Background queue
  const activeJobs = queue.listActive()
  push('background-queue', 'ok', activeJobs.length > 0 ? `${activeJobs.length} active background job(s).` : 'No active background jobs.')

  // 11. Declarative tool policies
  const declaredPolicies = Object.entries(cfg.tiers || {})
    .filter(([, entry]) => entry && typeof entry === 'object' && entry.toolPolicies)
    .map(([id]) => id)
  if (declaredPolicies.length === 0) {
    push('tool-policies', 'ok', 'No tier declares toolPolicies.')
  } else {
    const support = detectToolPolicySupport(ctx)
    push(
      'tool-policies',
      support.supported ? 'ok' : 'warn',
      support.supported
        ? `toolPolicies declared for ${declaredPolicies.join(', ')} and enforced by the host.`
        : `toolPolicies declared for ${declaredPolicies.join(', ')} but this host cannot enforce per-child tool filters.`,
      support.supported ? undefined : support.reason,
    )
  }

  // 12. Candidate ranking strategy
  push('ranking-strategy', 'ok', `rankingStrategy=${cfg.rankingStrategy || 'healthy'}`)

  // 13. Host compatibility matrix shipped with the package
  try {
    const compat = JSON.parse(readFileSync(new URL('../../compatibility.json', import.meta.url), 'utf8'))
    const hosts = Array.isArray(compat.supportedHosts) ? compat.supportedHosts.map(host => host.version).join(', ') : ''
    push('compatibility', 'ok', `recommendedHost ${compat.recommendedHost}${hosts ? `; supported: ${hosts}` : ''}.`)
  } catch {
    push('compatibility', 'warn', 'compatibility.json is not available in this install.', 'Reinstall the package or run npm run doctor:install to inspect the manifest.')
  }

  const summary = summarize(checks)
  return {
    ok: summary.fail === 0,
    status: summary.fail > 0 ? 'fail' : (summary.warn > 0 ? 'warn' : 'ok'),
    checks,
    summary,
    suggestions: checks.filter(check => check.hint && check.status !== 'ok').map(check => check.hint),
  }
}
