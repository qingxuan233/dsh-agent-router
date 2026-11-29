/**
 * Typert RPC service used by the Plugin Detail page (client.js) to view and
 * edit live routing rules.
 * @module dsh-agent-router/lib/router/rpc
 */

import { buildPresetConfig, buildExportPayload, parseImportPayload } from '../config-presets.js'
import { buildEvalReport, evalReportToCsv } from '../eval-routing.js'
import { classifyTask } from '../classifier.js'
import { discoverCliModels, probeLocalClis } from '../cli-runners.js'
import { readCostMeterSnapshot } from '../integrations.js'
import { applyCapabilityPolicy, inferTaskRequirements } from '../model-capabilities.js'
import { inspectMount } from '../profile-mount.js'
import { RPC_ENDPOINTS, contractVersion } from '../rpc-contract.js'
import { resolveTierRef, sortTierEntries, tierBand } from '../tier-presets.js'
import { TYPERT } from '../typert.host.js'
import { checkForUpdate } from '../update-check.js'
import { buildCandidates } from './candidates.js'
import { listDetailedCatalog, readSubagentModelSelectionStatus } from './catalog.js'
import { buildDoctorReport } from './doctor.js'
import { isLocalProviderId } from './local-models.js'
import { applyEcosystemPolicies } from './policy.js'
import { toLosslessJson } from './util.js'

/**
 * Resolve an optional tier id/name from the UI preview into a real tier key.
 * @param {unknown} ref
 * @param {Record<string, any>} tiers
 */
function resolveTestTier(ref, tiers) {
  if (ref === undefined || ref === null || String(ref).trim() === '') return undefined
  const id = resolveTierRef(ref, tiers)
  if (!id) {
    const available = sortTierEntries(tiers)
      .map(([tierId]) => `${tierId} (${tiers?.[tierId]?.name || tierId})`)
      .join(', ')
    throw new Error(`unknown tier "${ref}"; available tiers: ${available || 'none'}`)
  }
  return id
}

/**
 * @param {any} ctx
 * @param {{
 *   store: import('../ledger.js').RouterStore,
 *   queue: import('../job-runner.js').RouterJobRunner,
 *   currentConfig: () => Record<string, any>,
 *   getConfigSource: () => string,
 *   saveRouterConfig: (candidate: any) => Promise<any>,
 *   resetRouterConfig: () => Promise<any>,
 *   canUseProfileEditor: () => any,
 *   legacyConfig: import('../legacy-config.js').LegacyConfigStore,
 * }} runtime
 */
export function mountRouterRpc(ctx, runtime) {
  const {
    store,
    queue,
    currentConfig,
    getConfigSource,
    saveRouterConfig,
    resetRouterConfig,
    canUseProfileEditor,
    legacyConfig,
  } = runtime

  const rpcService = {
    async getState() {
      const config = currentConfig()
      const catalog = await listDetailedCatalog(ctx)
      let mount = null
      try {
        mount = inspectMount()
      } catch (error) {
        mount = { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
      }
      return {
        contract: {
          version: contractVersion(),
          endpoints: [...RPC_ENDPOINTS],
        },
        config,
        configSource: getConfigSource(),
        hasCustomOverride: getConfigSource() !== 'default',
        hasLegacyOverride: legacyConfig.getConfig() !== null && canUseProfileEditor() !== null,
        catalog,
        localProvidersDetected: catalog.filter(entry => isLocalProviderId(entry.id, entry)).map(entry => entry.id),
        localClis: probeLocalClis(),
        cliModels: discoverCliModels(),
        subagentModelSelection: readSubagentModelSelectionStatus(ctx),
        costMeter: await readCostMeterSnapshot(ctx),
        cooldowns: store.activeCooldowns(),
        activeJobs: queue.listActive(),
        routeMetrics: store.getRouteMetrics(),
        stats: store.stats(),
        recentRuns: store.listRuns(15),
        mount,
      }
    },
    async saveConfig(args) {
      return saveRouterConfig(args?.config ?? args)
    },
    async resetConfig() {
      return resetRouterConfig()
    },
    async importLegacyConfig() {
      const legacy = legacyConfig.getConfig()
      if (!legacy) return { ok: false, error: 'No legacy state.json config found' }
      return saveRouterConfig(legacy)
    },
    async applyPreset(args) {
      const name = String(args?.preset ?? '').trim()
      return saveRouterConfig(buildPresetConfig(currentConfig(), name))
    },
    async exportConfig() {
      return buildExportPayload(currentConfig())
    },
    async importConfig(args) {
      const payload = args?.payload ?? args?.config ?? args
      return saveRouterConfig(parseImportPayload(payload))
    },
    async exportMetrics(args) {
      const limit = Math.max(1, Math.min(500, Number(args?.limit) || 200))
      const report = buildEvalReport(store.listRuns(limit), { limit })
      if (args?.format === 'csv') {
        return { format: 'csv', csv: evalReportToCsv(report), stats: store.stats() }
      }
      return { format: 'json', report, stats: store.stats() }
    },
    async cancelRun(args) {
      const runId = String(args?.runId ?? args?.run_id ?? '').trim()
      if (!runId) throw new Error('cancelRun requires runId')
      const res = queue.cancel(runId, 'cancelled from UI')
      if (res.cancelled) {
        store.upsertRun({ runId, status: 'cancelled', progress: 'cancelled from UI' })
      }
      return { ok: true, runId, ...res }
    },
    async clearCooldowns(args) {
      const cleared = store.clearCooldowns(args?.key)
      return { ok: true, cleared }
    },
    async testPlan(args) {
      const task = String(args?.task ?? '').trim()
      if (!task) throw new Error('testPlan requires a non-empty task string')
      const cfg = currentConfig()
      const requestedTier = resolveTestTier(args?.tier, cfg.tiers)
      const classification = classifyTask({ task, tier: requestedTier, domain: args?.domain, tiers: cfg.tiers })
      const plan = await buildCandidates({
        ctx,
        caller: null,
        tier: classification.tier,
        preferBackend: args?.prefer_backend || cfg.preferBackend,
        policies: cfg.tiers,
        store,
        cfg,
      })
      const costSnap = await readCostMeterSnapshot(ctx)
      const adjusted = applyEcosystemPolicies(plan.candidates, {
        tier: classification.tier,
        band: tierBand(classification.tier, cfg.tiers),
        costSnap,
        contextSnap: { available: false },
        cfg,
        routeMetrics: store.getRouteMetrics(),
        rotationOffset: store.rotationOffset(classification.tier),
      })
      const requirements = inferTaskRequirements(task)
      const capability = applyCapabilityPolicy(adjusted.candidates, requirements)
      const policy = cfg.tiers[classification.tier]
      return toLosslessJson({
        classification,
        policyLabel: policy?.name || policy?.label || classification.tier,
        requirements,
        candidates: capability.candidates.map(c => ({
          kind: c.kind,
          key: c.key,
          ...(c.note ? { note: c.note } : {}),
        })),
        cooled: plan.cooled.map(c => ({ key: c.key, remainingMs: c.cooldownRemainingMs })),
        ecosystemNotes: [...adjusted.notes, ...capability.notes, ...plan.selectionNotes],
      })
    },
    async getRunStatus(args) {
      const runId = String(args?.runId ?? args?.run_id ?? '').trim()
      if (!runId) throw new Error('getRunStatus requires runId')
      const run = store.findRun(runId)
      const job = queue.get(runId)
      const terminal = new Set(['completed', 'failed', 'cancelled', 'killed'])
      const status = job?.status || run?.status || 'unknown'
      const startedAt = job?.startedAt ?? run?.startedAt ?? run?.createdAt ?? null
      const finishedAt = job?.finishedAt ?? (terminal.has(status) ? (run?.updatedAt ?? null) : null)
      let elapsedMs = job?.elapsedMs
      if (typeof elapsedMs !== 'number' && startedAt) {
        elapsedMs = Math.max(0, (finishedAt || Date.now()) - startedAt)
      }
      return {
        runId: run?.runId || runId,
        status,
        progress: job?.progress || run?.progress || null,
        elapsedMs: typeof elapsedMs === 'number' ? elapsedMs : null,
        tier: job?.tier || run?.tier || null,
        backend: job?.backend || run?.backend || null,
        routeKey: run?.routeKey || null,
        currentCandidate: run?.routeKey || null,
        sessionId: run?.sessionId || null,
        attempts: Array.isArray(run?.attempts) ? run.attempts : [],
        startedAt,
        finishedAt,
      }
    },
    async diagnose() {
      return buildDoctorReport({ ctx, cfg: currentConfig(), store, queue })
    },
    async checkUpdate(args) {
      return checkForUpdate({ force: Boolean(args?.force) })
    },
  }

  const missingHandlers = RPC_ENDPOINTS.filter(name => typeof rpcService[name] !== 'function')
  if (missingHandlers.length > 0) {
    throw new Error(`dsh-agent-router: RPC contract is missing handlers for ${missingHandlers.join(', ')}`)
  }

  Object.defineProperty(rpcService, 'typertRemote', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: {
      service: rpcService,
      serviceKey: 'dsh-agent-router',
      namespace: 'dsh-agent-router',
    },
  })
  if (typeof ctx.provide === 'function') {
    ctx.provide('dsh-agent-router', rpcService)
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['typert'], (typertCtx) => {
      const registry = typertCtx.typert
      if (!registry || typeof registry.getPackage !== 'function') return
      if (!registry.getPackage('dsh-agent-router', 'host')) {
        // Normal package-name loader entries are auto-registered by @deepseek-ai/dsh-typert-loader;
        // register manually only in tests/non-loader compositions or file:-URL dev reloaders.
        const entryName = ctx.fiber?.entry?.options?.name
        if (!ctx.fiber?.entry || (typeof entryName === 'string' && entryName.startsWith('file:'))) {
          return registry.register?.(TYPERT)
        }
        return
      }
      // Hot-upgrade compatibility: if DSH cached an older ./typert manifest missing new methods, register them cleanly
      const missing = TYPERT.invocations.filter(def => !registry.local?.get?.(`${def.namespace}/${def.method}`))
      if (missing.length > 0) {
        return registry.register?.({
          package: 'dsh-agent-router-compat',
          face: 'host',
          schemas: [],
          model: { services: [], events: [], objects: [] },
          invocations: missing.map(def => ({ ...def, id: `dsh-agent-router-compat#dsh-agent-router/${def.method}` })),
        })
      }
    })
  }
}
