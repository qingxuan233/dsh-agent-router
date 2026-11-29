/**
 * Multi-agent orchestration and difficulty-based model router for DeepSeek Harness.
 *
 * Unifies:
 *   - Difficulty classification & routing (T1 Light -> T2 Standard -> T3 Hard -> T4 Review)
 *   - Native DSH subagents (`spawn`) + Local agent CLIs (`claude`, `codex`, `gemini`, `opencode`)
 *   - Circuit-breaker health cooldowns & ordered failover
 *   - Automatic tier escalation when a lower-tier attempt fails
 *   - Session continuation across both DSH subagents and local CLIs (`router_continue`)
 *   - Optional Git worktree isolation for parallel write tasks
 *
 * Zero external npm imports by design so `link:` workspace installs resolve cleanly.
 * @module dsh-agent-router
 */

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  TIERS,
  classifyTask,
  mergeTierPolicies,
  nextEscalationTier,
  recommendCatalogRoutes,
} from './lib/classifier.js'
import {
  SUPPORTED_CLIS,
  discoverCliModels,
  executeCliAgent,
  probeLocalClis,
} from './lib/cli-runners.js'
import {
  DEFAULT_COOLDOWN_MS,
  DEFAULT_MAX_RUNS,
  RouterStore,
  rankCandidatesWithMetrics,
  routeKey,
} from './lib/ledger.js'
import {
  Config as RouterConfigSchema,
  readConfigValue,
  unwrapConfigObject,
} from './lib/config-schema.js'
import { CliTaskQueue } from './lib/task-queue.js'
import {
  isDeepSeekFamilyRoute,
  readContextPressure,
  readCostMeterSnapshot,
} from './lib/integrations.js'
import { TYPERT } from './lib/typert.host.js'
import {
  cleanupIsolatedWorktree,
  createIsolatedWorktree,
  getRepoRoot,
  inspectWorktreeDiff,
  mergeIsolatedWorktree,
  readWorktreePatch,
} from './lib/worktree.js'

export const Config = RouterConfigSchema
export const inject = ['tools', 'systemPrompt', 'subagents', 'agents']

const PLAN_TOOL = 'router_plan'
const DISPATCH_TOOL = 'router_dispatch'
const CONTINUE_TOOL = 'router_continue'
const STATUS_TOOL = 'router_status'

function describeThrown(value) {
  try {
    return value instanceof Error ? `${value.name}: ${value.message}` : String(value)
  } catch {
    return 'unrenderable error'
  }
}

/**
 * Recursively normalize a return payload into lossless JSON:
 * omits `undefined` object properties, replaces `undefined` array slots
 * and non-finite numbers (`NaN`, `Infinity`, `-0`) with JSON-safe values.
 */
export function toLosslessJson(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (value === undefined || typeof value !== 'object') {
    return null
  }
  if (seen.has(value)) return null
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map(item => (item === undefined ? null : toLosslessJson(item, seen)))
    }
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      out[k] = toLosslessJson(v, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function callerCwd(agent) {
  return agent?.cwd || agent?.session?.header?.cwd || process.cwd()
}

function readSessionModelPolicy(agent) {
  try {
    const events = agent?.session?.snapshotEvents?.()
    if (!Array.isArray(events)) return null
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (ev?.type === 'subagent/model-selection-policy' && Array.isArray(ev.data?.allowedModels)) {
        return ev.data.allowedModels
      }
    }
  } catch {
    // Ignore when session snapshot is unavailable
  }
  return null
}

function readParentRoute(agent) {
  try {
    const reqCfg = agent?.session?.requestHeader?.()?.config
    if (reqCfg && typeof reqCfg.provider === 'string' && typeof reqCfg.model === 'string') {
      return { provider: reqCfg.provider, model: reqCfg.model }
    }
  } catch {}
  const opts = agent?.agentOptions || agent?.options || agent?.session?.header?.agentOptions
  if (opts && typeof opts.provider === 'string' && typeof opts.model === 'string') {
    return { provider: opts.provider, model: opts.model }
  }
  return null
}

function readSubagentModelSelectionStatus(ctx) {
  try {
    const svc = ctx.get?.('subagentModelSelection')
    if (svc && typeof svc.current === 'function') {
      const cur = svc.current()
      return {
        available: true,
        enabled: cur?.enabled === true,
        allowedModels: Array.isArray(cur?.allowedModels) ? cur.allowedModels : [],
      }
    }
  } catch {}
  return { available: false, enabled: false, allowedModels: [] }
}

async function discoverLiveDshCatalog(ctx) {
  const llm = ctx.get?.('llm')
  if (!llm || typeof llm.listProviders !== 'function') {
    return { available: false, providers: new Map() }
  }
  const providers = new Map()
  try {
    const list = llm.listProviders() || []
    for (const p of list) {
      let modelIds = null
      if (typeof llm.listModels === 'function') {
        try {
          const models = await llm.listModels(p.id)
          if (Array.isArray(models)) {
            modelIds = new Set(models.map(m => m.id))
          }
        } catch {
          modelIds = null
        }
      }
      providers.set(p.id, { info: p, models: modelIds })
    }
    return { available: true, providers }
  } catch {
    return { available: false, providers: new Map() }
  }
}

function isDshRouteAllowed(route, catalog, sessionAllowlist, parentRoute) {
  if (sessionAllowlist !== null) {
    const inAllowlist = sessionAllowlist.some(
      a => a.provider === route.provider && a.model === route.model,
    )
    if (!inAllowlist) return false
  } else if (parentRoute) {
    if (route.provider !== parentRoute.provider || route.model !== parentRoute.model) {
      return false
    }
  }
  if (!catalog.available) return true
  const prov = catalog.providers.get(route.provider)
  if (!prov) return false
  if (prov.models !== null && !prov.models.has(route.model)) return false
  return true
}

/**
 * Build ordered candidate list for a tier & backend preference.
 */
async function buildCandidates({ ctx, caller, tier, preferBackend, policies, store }) {
  const policy = policies[tier] || policies.T2
  const catalog = await discoverLiveDshCatalog(ctx)
  const hostPolicy = readSubagentModelSelectionStatus(ctx)
  const sessionAllowlist = caller
    ? readSessionModelPolicy(caller)
    : (hostPolicy.enabled ? hostPolicy.allowedModels : null)
  const parentRoute = readParentRoute(caller)
  const localClis = probeLocalClis()

  const dshCandidates = []
  const blockedDshRoutes = []
  const seenDsh = new Set()
  for (const entry of policy.dsh || []) {
    const id = `${entry.provider}/${entry.model}`
    if (seenDsh.has(id)) continue
    if (isDshRouteAllowed(entry, catalog, sessionAllowlist, parentRoute)) {
      seenDsh.add(id)
      dshCandidates.push({ kind: 'dsh', ...entry })
    } else {
      const reason = sessionAllowlist !== null
        ? 'not in subagent-model-selection-settings allowedModels'
        : (parentRoute && (entry.provider !== parentRoute.provider || entry.model !== parentRoute.model)
          ? 'subagent-model-selection disabled; limited to parent route'
          : 'provider/model not registered in ctx.llm')
      blockedDshRoutes.push({ route: id, reason })
    }
  }
  // If configured routes had zero live/allowed matches, try smart catalog synthesis first
  if (dshCandidates.length === 0 && catalog.available) {
    const catalogArray = Array.from(catalog.providers.entries()).map(([id, entry]) => ({
      id,
      models: entry.models ? Array.from(entry.models).map(mid => ({ id: mid })) : [],
    }))
    const recommended = recommendCatalogRoutes(catalogArray, { tier, parentRoute })
    for (const rec of recommended) {
      const id = `${rec.provider}/${rec.model}`
      if (!seenDsh.has(id) && isDshRouteAllowed(rec, catalog, sessionAllowlist, parentRoute)) {
        seenDsh.add(id)
        dshCandidates.push(rec)
      }
    }
  }
  // If sessionAllowlist had routes not explicitly listed in tier config, append them as backup
  if (sessionAllowlist && dshCandidates.length === 0) {
    for (const allowed of sessionAllowlist) {
      const id = `${allowed.provider}/${allowed.model}`
      if (!seenDsh.has(id) && isDshRouteAllowed(allowed, catalog, sessionAllowlist, parentRoute)) {
        seenDsh.add(id)
        dshCandidates.push({ kind: 'dsh', provider: allowed.provider, model: allowed.model, note: 'Session allowlist fallback' })
      }
    }
  }
  // If no allowlist exists and parentRoute is known, ensure parent route is available as fallback
  let parentFallbackUsed = false
  if (dshCandidates.length === 0 && parentRoute && isDshRouteAllowed(parentRoute, catalog, sessionAllowlist, parentRoute)) {
    parentFallbackUsed = true
    dshCandidates.push({ kind: 'dsh', provider: parentRoute.provider, model: parentRoute.model, note: 'Parent route fallback' })
  }

  const cliCandidates = []
  for (const entry of policy.cli || []) {
    if (localClis[entry.backend]?.installed) {
      cliCandidates.push({ kind: 'cli', ...entry, binPath: localClis[entry.backend].path })
    }
  }

  let ordered = []
  const effectivePrefer = preferBackend && preferBackend !== 'auto'
    ? preferBackend
    : (policy.preferBackend || 'auto')

  if (effectivePrefer === 'dsh') {
    // When T1 falls back to an expensive parent route and fast local CLIs are available, keep DSH fallback only if no CLI exists or user explicitly forced 'dsh'
    ordered = [...dshCandidates, ...cliCandidates]
  } else if (effectivePrefer === 'cli') {
    ordered = [...cliCandidates, ...dshCandidates]
  } else if (SUPPORTED_CLIS.includes(effectivePrefer)) {
    const picked = cliCandidates.filter(c => c.backend === effectivePrefer)
    if (picked.length > 0) {
      ordered = picked
    } else if (localClis[effectivePrefer]?.installed) {
      ordered = [{ kind: 'cli', backend: effectivePrefer, binPath: localClis[effectivePrefer].path, note: 'Explicit CLI backend' }]
    }
  } else {
    // 'auto': interleave DSH first for T1/T2 (unless T1 only has parent-route fallback and CLIs exist), or CLI+DSH balanced for T3/T4
    if (tier === 'T3' || tier === 'T4') {
      const maxLen = Math.max(dshCandidates.length, cliCandidates.length)
      for (let i = 0; i < maxLen; i++) {
        if (dshCandidates[i]) ordered.push(dshCandidates[i])
        if (cliCandidates[i]) ordered.push(cliCandidates[i])
      }
    } else if (tier === 'T1' && parentFallbackUsed && cliCandidates.length > 0) {
      ordered = [...cliCandidates, ...dshCandidates]
    } else {
      ordered = [...dshCandidates, ...cliCandidates]
    }
  }

  const healthy = []
  const cooled = []
  const now = Date.now()
  for (const c of ordered) {
    const key = routeKey(c)
    const health = store.checkHealth(key, now)
    if (health.available) {
      healthy.push({ ...c, key })
    } else {
      cooled.push({ ...c, key, cooldownRemainingMs: health.remainingMs, cooldownReason: health.reason })
    }
  }

  return {
    candidates: healthy.length > 0 ? healthy : cooled,
    allCooled: healthy.length === 0 && cooled.length > 0,
    cooled,
    blockedDshRoutes,
    localClis,
    subagentModelSelectionEnabled: sessionAllowlist !== null,
    parentFallbackUsed,
  }
}

function applyEcosystemPolicies(candidates, { tier, costSnap, contextSnap, cfg, routeMetrics }) {
  const notes = []
  let ordered = candidates.slice()

  // 0. Adaptive EWMA latency & reliability re-ranking
  if (cfg.adaptiveRanking !== false && routeMetrics) {
    const ranked = rankCandidatesWithMetrics(ordered, routeMetrics, { tier, enabled: true })
    ordered = ranked.candidates
    for (const adj of ranked.adjustments) {
      notes.push(`adaptive-routing: ${adj}`)
    }
  }

  // 1. dsh-cost-meter peak avoidance: deprioritize DeepSeek-family routes during 2x peak hours
  if (cfg.peakAvoidance && costSnap?.available && costSnap.peak?.isPeak) {
    const nonPeak = ordered.filter(c => !isDeepSeekFamilyRoute(c))
    const peakRoutes = ordered.filter(c => isDeepSeekFamilyRoute(c))
    if (nonPeak.length > 0 && peakRoutes.length > 0) {
      ordered = [...nonPeak, ...peakRoutes]
      notes.push('dsh-cost-meter: peak 2x pricing active — deprioritized DeepSeek-family routes')
    }
  }

  // 2. dsh-cost-meter budget guard: when near/at budget limit, prefer low-cost/CLI routes over expensive T3 DSH models
  if (cfg.budgetGuard && costSnap?.available && (costSnap.budget?.exhausted || (costSnap.budget?.nearLimit && tier === 'T3'))) {
    const cliOrLight = ordered.filter(c => c.kind === 'cli' || /flash|eco|mini/i.test(c.model || ''))
    const others = ordered.filter(c => !(c.kind === 'cli' || /flash|eco|mini/i.test(c.model || '')))
    if (cliOrLight.length > 0) {
      ordered = [...cliOrLight, ...others]
      notes.push(
        costSnap.budget.exhausted
          ? `dsh-cost-meter: budget exhausted (${costSnap.symbol}${costSnap.budget.used.toFixed(2)}/${costSnap.symbol}${costSnap.budget.amount.toFixed(2)}) — preferring local CLI / low-cost routes`
          : `dsh-cost-meter: budget near limit (${Math.round(costSnap.budget.ratio * 100)}%) — preferring economical routes`,
      )
    }
  }

  // 3. dsh-context / session pressure: warn when parent context is already heavy
  if (contextSnap?.available && contextSnap.high) {
    const pct = Math.round((contextSnap.ratio ?? 0) * 100)
    notes.push(`context-pressure: parent context at ${pct}% — offloading work to isolated child/CLI protects main window`)
  }

  return { candidates: ordered, notes }
}

export function apply(ctx, raw) {
  install(ctx, raw)
}

function sanitizeConfigInput(input, baseConfig) {
  const src = input && typeof input === 'object' ? input : {}
  const preferBackend = typeof src.preferBackend === 'string' ? src.preferBackend : baseConfig.preferBackend
  const autoEscalate = typeof src.autoEscalate === 'boolean' ? src.autoEscalate : baseConfig.autoEscalate
  const budgetGuard = typeof src.budgetGuard === 'boolean' ? src.budgetGuard : baseConfig.budgetGuard
  const peakAvoidance = typeof src.peakAvoidance === 'boolean' ? src.peakAvoidance : baseConfig.peakAvoidance
  const adaptiveRanking = typeof src.adaptiveRanking === 'boolean' ? src.adaptiveRanking : (baseConfig.adaptiveRanking !== false)
  const defaultBackground = typeof src.defaultBackground === 'boolean' ? src.defaultBackground : (baseConfig.defaultBackground === true)
  const maxConcurrentCli = Math.max(1, Math.min(16, Math.round(Number(src.maxConcurrentCli ?? baseConfig.maxConcurrentCli ?? 3))))
  const cooldownMs = Math.max(5000, Math.round(Number(src.cooldownMs ?? baseConfig.cooldownMs)))
  const defaultTimeoutMs = Math.max(10_000, Math.round(Number(src.defaultTimeoutMs ?? baseConfig.defaultTimeoutMs)))
  const mergedTiers = mergeTierPolicies(baseConfig.tiers)
  if (src.tiers && typeof src.tiers === 'object') {
    for (const tier of TIERS) {
      const t = src.tiers[tier]
      if (!t || typeof t !== 'object') continue
      mergedTiers[tier] = {
        ...mergedTiers[tier],
        preferBackend: typeof t.preferBackend === 'string' ? t.preferBackend : mergedTiers[tier].preferBackend,
        escalateTo: t.escalateTo === null || TIERS.includes(t.escalateTo) ? t.escalateTo : mergedTiers[tier].escalateTo,
        dsh: Array.isArray(t.dsh)
          ? t.dsh.filter(x => x && typeof x.provider === 'string' && x.provider.trim() && typeof x.model === 'string' && x.model.trim())
            .map(x => ({
              provider: x.provider.trim(),
              model: x.model.trim(),
              ...(typeof x.reasoningEffort === 'string' && x.reasoningEffort.trim() ? { reasoningEffort: x.reasoningEffort.trim() } : {}),
              ...(typeof x.note === 'string' && x.note.trim() ? { note: x.note.trim() } : {}),
            }))
          : mergedTiers[tier].dsh,
        cli: Array.isArray(t.cli)
          ? t.cli.filter(x => x && SUPPORTED_CLIS.includes(x.backend))
            .map(x => ({
              backend: x.backend,
              ...(typeof x.model === 'string' && x.model.trim() ? { model: x.model.trim() } : {}),
              ...(typeof x.effort === 'string' && x.effort.trim() ? { effort: x.effort.trim() } : {}),
              ...(typeof x.note === 'string' && x.note.trim() ? { note: x.note.trim() } : {}),
            }))
          : mergedTiers[tier].cli,
      }
    }
  }
  return {
    preferBackend,
    autoEscalate,
    budgetGuard,
    peakAvoidance,
    adaptiveRanking,
    defaultBackground,
    maxConcurrentCli,
    cooldownMs,
    defaultTimeoutMs,
    tiers: mergedTiers,
  }
}

async function listDetailedCatalog(ctx) {
  const llm = ctx.get?.('llm')
  if (!llm || typeof llm.listProviders !== 'function') return []
  const out = []
  try {
    const providers = llm.listProviders() || []
    for (const p of providers) {
      let models = []
      if (typeof llm.listModels === 'function') {
        try {
          const list = await llm.listModels(p.id)
          if (Array.isArray(list)) {
            models = list.map(m => ({
              id: m.id,
              name: m.name || m.id,
              efforts: Array.isArray(m.reasoning?.efforts) ? m.reasoning.efforts.map(e => e.id) : [],
            }))
          }
        } catch {}
      }
      out.push({ id: p.id, name: p.name || p.id, models })
    }
  } catch {}
  return out
}

function install(ctx, raw) {
  const settings = unwrapConfigObject(raw)
  const buildBaseConfig = (s) => ({
    preferBackend: typeof s.preferBackend === 'string' ? s.preferBackend : 'auto',
    autoEscalate: s.autoEscalate !== false,
    budgetGuard: s.budgetGuard !== false,
    peakAvoidance: s.peakAvoidance === true,
    adaptiveRanking: s.adaptiveRanking !== false,
    defaultBackground: s.defaultBackground === true,
    maxConcurrentCli: Math.max(1, Math.min(16, Number(s.maxConcurrentCli ?? 3))),
    cooldownMs: Math.max(1000, Number(s.cooldownMs ?? DEFAULT_COOLDOWN_MS)),
    defaultTimeoutMs: Math.max(10_000, Number(s.defaultTimeoutMs ?? 300_000)),
    tiers: mergeTierPolicies(s.tiers),
  })
  const baseConfig = buildBaseConfig(settings)

  const store = new RouterStore({
    filePath: readConfigValue(raw?.ledgerFile, settings.ledgerFile),
    maxRuns: readConfigValue(raw?.maxRuns, settings.maxRuns) ?? DEFAULT_MAX_RUNS,
    cooldownMs: baseConfig.cooldownMs,
    logger: ctx.logger,
  })
  const queue = new CliTaskQueue({ maxConcurrent: baseConfig.maxConcurrentCli })
  ctx.effect?.(() => () => queue.dispose(), 'dsh-agent-router: cli task queue')

  // Subscribe to volatile Config ref updates (from configEditor / cordis.patch.yml)
  if (raw && typeof raw === 'object') {
    for (const ref of Object.values(raw)) {
      if (ref && typeof ref.subscribe === 'function') {
        const unsub = ref.subscribe(() => {
          const live = buildBaseConfig(unwrapConfigObject(raw))
          Object.assign(baseConfig, live)
          store.cooldownMs = live.cooldownMs
          queue.setMaxConcurrent(live.maxConcurrentCli)
        })
        ctx.effect?.(() => unsub, 'dsh-agent-router: volatile config sync')
      }
    }
  }

  const canUseProfileEditor = () => {
    const entry = ctx.fiber?.entry
    const editor = ctx.get?.('configEditor')
    if (!entry || !editor || typeof editor.edit !== 'function') return null
    try {
      const entries = typeof editor.entries === 'function' ? editor.entries() : [entry]
      if (Array.isArray(entries) && !entries.includes(entry)) return null
    } catch {}
    return { entry, editor }
  }

  const hasProfileOverride = () => {
    const ed = canUseProfileEditor()
    if (!ed) return false
    try {
      const cfg = ed.entry.options?.config
      return Boolean(cfg && typeof cfg === 'object' && Object.keys(cfg).length > 0)
    } catch {
      return false
    }
  }

  const getConfigSource = () => {
    if (hasProfileOverride()) return 'profile-patch'
    if (store.getConfig() !== null) return 'legacy-state'
    return 'default'
  }

  const saveRouterConfig = async (candidate) => {
    const next = sanitizeConfigInput(candidate, baseConfig)
    const ed = canUseProfileEditor()
    if (ed) {
      await ed.editor.edit(ed.entry, () => next)
      // Keep store override clear so profile cordis.patch.yml is the single source of truth
      if (store.getConfig() !== null) store.clearConfig()
      Object.assign(baseConfig, next)
    } else {
      store.setConfig(next)
    }
    store.cooldownMs = next.cooldownMs
    queue.setMaxConcurrent(next.maxConcurrentCli)
    return { ok: true, config: next, configSource: getConfigSource() }
  }

  const resetRouterConfig = async () => {
    const ed = canUseProfileEditor()
    if (ed) {
      await ed.editor.edit(ed.entry, () => ({}))
    }
    store.clearConfig()
    const freshDefaults = buildBaseConfig(unwrapConfigObject(raw))
    Object.assign(baseConfig, freshDefaults)
    const config = currentConfig()
    return { ok: true, config, configSource: getConfigSource() }
  }

  const activeWriteDirs = new Map()
  const currentConfig = () => {
    const uiOverride = store.getConfig()
    const resolved = uiOverride ? sanitizeConfigInput(uiOverride, baseConfig) : baseConfig
    store.cooldownMs = resolved.cooldownMs
    queue.setMaxConcurrent(resolved.maxConcurrentCli)
    return resolved
  }

  const notifyParentAgent = (caller, text) => {
    if (!caller) return
    try {
      const liveAgent = ctx.agents?.get?.(caller.id) || caller
      if (liveAgent?.ctx?.fiber?.state !== undefined && liveAgent.ctx.fiber.state !== 2) return
      const msg = {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text }],
      }
      if (liveAgent.status === 'running' && typeof liveAgent.steer === 'function') {
        liveAgent.steer(msg)
      } else if (typeof liveAgent.followup === 'function') {
        liveAgent.followup(msg)
      }
    } catch (err) {
      ctx.logger?.warn?.(`dsh-agent-router: could not notify parent agent: ${describeThrown(err)}`)
    }
  }

  ctx.on?.('agent/disposed', ({ agent }) => {
    const sid = agent?.session?.id || agent?.id
    if (sid) queue.cancelByParent(sid, 'parent session disposed')
  })

  // Track DSH native subagent completions back into the ledger
  ctx.on?.('subagent/end', (info) => {
    if (!info) return
    const run = store.findRun(info.id) || store.findRun(info.name)
    if (!run || run.backend !== 'dsh') return
    const ok = info.stopReason === 'completed'
    const durationMs = run.startedAt ? Math.max(0, Date.now() - run.startedAt) : undefined
    const lastText = Array.isArray(info.lastAssistantMessage)
      ? info.lastAssistantMessage
          .filter(b => b && b.type === 'text' && typeof b.text === 'string')
          .map(b => b.text)
          .join('')
          .slice(0, 500)
      : undefined
    store.recordRouteMetric(run.routeKey, { ok, durationMs })
    if (ok) {
      store.recordSuccess(run.routeKey)
      store.upsertRun({
        runId: run.runId,
        status: 'completed',
        childId: info.id,
        stopReason: info.stopReason,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(lastText ? { summary: lastText } : {}),
      })
    } else {
      const reason = `subagent ended: ${info.stopReason || 'failed'}`
      store.recordFailure(run.routeKey, reason)
      const escTier = currentConfig().tiers[run.tier]?.escalateTo ?? nextEscalationTier(run.tier)
      store.upsertRun({
        runId: run.runId,
        status: 'failed',
        childId: info.id,
        stopReason: info.stopReason,
        ...(durationMs !== undefined ? { durationMs } : {}),
        escalationSuggested: escTier,
        ...(lastText ? { summary: lastText } : {}),
      })
      if (escTier) {
        ctx.logger?.info?.(`dsh-agent-router: DSH run ${run.runId} (${run.tier}) failed; consider router_dispatch with tier=${escTier}`)
      }
    }
  })

  const continueDshChild = async (caller, childTarget, text, signal) => {
    const root = ctx.subagents.rootOf(caller)
    const rows = await ctx.subagents.listDescendants(root.id, signal)
    const row = rows.find(r => (r.path ?? r.id) === childTarget || r.id === childTarget)
    const targetId = row ? row.id : await ctx.subagents.resolveName(caller, childTarget, signal)
    const liveBefore = ctx.agents.get(targetId) !== undefined
    const messageId = await ctx.subagents.sendMessage(
      caller,
      targetId,
      [{ type: 'text', text }],
      { signal: signal || AbortSignal.timeout(120_000) },
    )
    const child = ctx.agents.get(targetId)
    if (child !== undefined) {
      const parked = [...(child.inbox?.nextTurn || []), ...(child.inbox?.nextStep || [])]
        .find(m => m.id === messageId)
      if (parked !== undefined) {
        if (child.status === 'running') child.steer(parked)
        else child.followup(parked)
      }
    }
    return { targetId, resumed: !liveBefore, messageId: String(messageId || targetId) }
  }

  // 1. router_plan
  ctx.tools.register({
    name: PLAN_TOOL,
    description:
      'Analyze task difficulty (T1 Light, T2 Standard, T3 Hard, T4 Review) and preview the ranked candidate chain across DSH native models and local CLIs (claude, codex, gemini, opencode) without executing anything.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['task'],
      properties: {
        task: { type: 'string', description: 'Task description to classify and plan routing for.' },
        tier: { type: 'string', enum: TIERS, description: 'Optional explicit difficulty tier override (T1-T4).' },
        domain: { type: 'string', enum: ['general', 'code', 'research', 'review'], description: 'Optional task domain.' },
        prefer_backend: { type: 'string', enum: ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode'], description: 'Optional preferred execution backend.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, val) => [{
        type: 'text',
        text: [
          `Tier: ${val.classification.tier} (${val.policyLabel}) | Domain: ${val.classification.domain} | Reasons: ${val.classification.reasons.join('; ')}`,
          'Candidates:',
          ...val.candidates.map((c, i) => `  ${i + 1}. [${c.kind}] ${c.key}${c.note ? ` — ${c.note}` : ''}`),
          ...(val.blockedDshRoutes?.length ? [`Filtered DSH routes: ${val.blockedDshRoutes.map(b => `${b.route} (${b.reason})`).join('; ')}`] : []),
          ...(val.cooled?.length ? [`Cooled routes: ${val.cooled.map(c => `${c.key} (${Math.ceil(c.remainingMs / 1000)}s)`).join('; ')}`] : []),
          ...(val.ecosystemNotes?.length ? [`Ecosystem hints: ${val.ecosystemNotes.join(' | ')}`] : []),
          val.escalationTier ? `Escalation target on failure: ${val.escalationTier}` : 'Escalation target: none (top tier)',
        ].join('\n'),
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = exec.agent
      if (!caller) throw new Error(`${PLAN_TOOL} requires a calling agent`)
      const cfg = currentConfig()
      const classification = classifyTask({ task: args.task, tier: args.tier, domain: args.domain })
      const [plan, costSnap, contextSnap] = await Promise.all([
        buildCandidates({
          ctx,
          caller,
          tier: classification.tier,
          preferBackend: args.prefer_backend || cfg.preferBackend,
          policies: cfg.tiers,
          store,
        }),
        readCostMeterSnapshot(ctx),
        readContextPressure(caller, ctx),
      ])
      const adjusted = applyEcosystemPolicies(plan.candidates, {
        tier: classification.tier,
        costSnap,
        contextSnap,
        cfg,
        routeMetrics: store.getRouteMetrics(),
      })
      const policy = cfg.tiers[classification.tier]
      return toLosslessJson({
        classification,
        policyLabel: policy.label,
        escalationTier: policy.escalateTo ?? nextEscalationTier(classification.tier),
        allCooled: plan.allCooled,
        subagentModelSelectionEnabled: plan.subagentModelSelectionEnabled,
        parentFallbackUsed: plan.parentFallbackUsed,
        candidates: adjusted.candidates.map(c => ({
          kind: c.kind,
          key: c.key,
          ...(c.provider !== undefined ? { provider: c.provider } : {}),
          ...(c.model !== undefined ? { model: c.model } : {}),
          ...(c.backend !== undefined ? { backend: c.backend } : {}),
          ...((c.reasoningEffort || c.effort) !== undefined ? { effort: c.reasoningEffort || c.effort } : {}),
          ...(c.note !== undefined ? { note: c.note } : {}),
        })),
        cooled: plan.cooled.map(c => ({ key: c.key, remainingMs: c.cooldownRemainingMs, reason: c.cooldownReason })),
        blockedDshRoutes: plan.blockedDshRoutes,
        ecosystemNotes: [
          ...adjusted.notes,
          ...(plan.parentFallbackUsed && !plan.subagentModelSelectionEnabled
            ? ['subagent-model-selection is disabled; enable subagent-model-selection-settings in DSH to allow native subagents to switch across tier models']
            : []),
        ],
        costMeter: costSnap,
        contextPressure: contextSnap,
      })
    },
  })

  // 2. router_dispatch
  ctx.tools.register({
    name: DISPATCH_TOOL,
    description:
      'Route and execute a task across DSH subagents or local agent CLIs (claude, codex, gemini, opencode) based on difficulty tier (T1 Light, T2 Standard, T3 Hard, T4 Review). Supports health-aware failover, optional failure escalation to a higher tier, session persistence for follow-ups, and optional Git worktree isolation.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'prompt'],
      properties: {
        description: { type: 'string', description: 'Short 3-8 word label for this task.' },
        prompt: { type: 'string', description: 'Complete self-contained task prompt.' },
        tier: { type: 'string', enum: TIERS, description: 'Difficulty tier (T1-T4). Omit for automatic classification.' },
        domain: { type: 'string', enum: ['general', 'code', 'research', 'review'], description: 'Optional domain hint.' },
        backend: { type: 'string', enum: ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode'], description: 'Backend preference (default: auto).' },
        cwd: { type: 'string', description: 'Working directory (defaults to caller workspace).' },
        use_worktree: { type: 'boolean', description: 'Isolate CLI edits in a dedicated Git worktree branch (default: false).' },
        permission_mode: { type: 'string', enum: ['read-only', 'workspace-write', 'auto'], description: 'Execution permission level for CLI agents (default: workspace-write).' },
        auto_escalate: { type: 'boolean', description: 'Escalate to the next difficulty tier if all candidates in the initial tier fail (default: true).' },
        background: { type: 'boolean', description: 'Run external CLI dispatches asynchronously in the background queue and wake the parent on completion (default: false or config.defaultBackground).' },
        timeout_ms: { type: 'integer', minimum: 5000, maximum: 1800000, description: 'CLI timeout in milliseconds (default: 300000).' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, val) => {
        if (val.mode === 'dsh-subagent') {
          return [{
            type: 'text',
            text: `[${val.runId}] Dispatched DSH subagent "${val.childName}" on ${val.route} (tier ${val.tier}). Result will arrive via completion notice.`,
          }]
        }
        if (val.mode === 'cli-async') {
          return [{
            type: 'text',
            text: `[${val.runId}] Queued async CLI dispatch on tier ${val.tier} (status=${val.status}). Use router_status or wait for completion notice.`,
          }]
        }
        const header = `[${val.runId}] ${val.ok ? 'Completed' : 'Failed'} via ${val.backend}${val.model ? ` (${val.model})` : ''} [tier ${val.tier}, ${val.durationMs}ms]`
          + (val.escalatedFrom ? ` [escalated from ${val.escalatedFrom}]` : '')
          + (val.sessionId ? ` session=${val.sessionId}` : '')
        const wt = val.worktreeDiff ? `\nWorktree branch: ${val.worktreeDiff.branch} (dirty=${val.worktreeDiff.dirty})\n${val.worktreeDiff.diffStat || val.worktreeDiff.statusShort}` : ''
        const body = val.ok ? val.output : `Error: ${val.error}`
        return [{ type: 'text', text: `${header}${wt}\n\n${body}` }]
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      kind: 'run',
      title: `Route ${args.tier ? `${args.tier} ` : ''}${args.backend && args.backend !== 'auto' ? `(${args.backend}) ` : ''}task: ${args.description || 'dispatch'}`,
    }),
    presentResult: (_args, val) => ({
      card: 'generic',
      kind: 'run',
      title: val?.mode === 'dsh-subagent'
        ? `Dispatched ${val.childName} (${val.route})`
        : val?.mode === 'cli-async'
          ? `Queued async ${val.runId} (${val.tier})`
          : `${val?.ok ? 'Completed' : 'Failed'} ${val?.backend || 'router'} (${val?.tier || '?'})`,
    }),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = exec.agent
      if (!caller) throw new Error(`${DISPATCH_TOOL} requires a calling agent`)

      const runId = `rt-${randomUUID().slice(0, 8)}`
      const baseCwd = args.cwd ? resolve(callerCwd(caller), args.cwd) : callerCwd(caller)
      const classification = classifyTask({
        task: `${args.description}\n${args.prompt}`,
        tier: args.tier,
        domain: args.domain,
      })
      const cfg = currentConfig()
      const preferBackend = args.backend || cfg.preferBackend
      const allowEscalate = args.auto_escalate ?? cfg.autoEscalate
      const timeoutMs = args.timeout_ms ?? cfg.defaultTimeoutMs
      const permissionMode = args.permission_mode || (classification.tier === 'T4' ? 'read-only' : 'workspace-write')
      const wantBackground = args.background ?? cfg.defaultBackground

      const [costSnap, contextSnap] = await Promise.all([
        readCostMeterSnapshot(ctx),
        readContextPressure(caller, ctx),
      ])

      const tryTier = async (tierName, escalatedFrom = null, { signal = exec.signal, onProgress } = {}) => {
        const plan = await buildCandidates({
          ctx,
          caller,
          tier: tierName,
          preferBackend,
          policies: cfg.tiers,
          store,
        })
        if (plan.candidates.length === 0) {
          return { ok: false, error: `No healthy or configured candidates available for tier ${tierName} (backend=${preferBackend})` }
        }
        const adjusted = applyEcosystemPolicies(plan.candidates, {
          tier: tierName,
          costSnap,
          contextSnap,
          cfg,
          routeMetrics: store.getRouteMetrics(),
        })

        const attempts = []
        for (const candidate of adjusted.candidates) {
          if (candidate.kind === 'dsh') {
            try {
              const llm = ctx.get?.('llm')
              if (llm && typeof llm.resolveCallConfig === 'function') {
                await llm.resolveCallConfig({
                  provider: candidate.provider,
                  model: candidate.model,
                  ...(candidate.reasoningEffort ? { reasoningEffort: candidate.reasoningEffort } : {}),
                }, signal)
              }
              const maxDepth = typeof ctx.subagents?.resolveMaxDepth === 'function'
                ? ctx.subagents.resolveMaxDepth()
                : undefined
              const started = await ctx.subagents.startActivation({
                provider: 'spawn',
                label: args.description,
                cwd: baseCwd,
                prompt: [{ type: 'text', text: escalatedFrom
                  ? `[Escalated from ${escalatedFrom} due to prior failure]\n\n${args.prompt}`
                  : args.prompt }],
                parent: caller,
                agentOptions: {
                  provider: candidate.provider,
                  model: candidate.model,
                  ...(candidate.reasoningEffort ? { reasoningEffort: candidate.reasoningEffort } : {}),
                },
                ...(maxDepth !== undefined ? { maxDepth } : {}),
                signal,
                delivery: 'parent',
              })
              started.result?.catch?.(() => {})
              store.upsertRun({
                runId,
                description: args.description,
                tier: tierName,
                domain: classification.domain,
                backend: 'dsh',
                routeKey: candidate.key,
                route: `${candidate.provider}/${candidate.model}`,
                model: candidate.model,
                cwd: baseCwd,
                startedAt: Date.now(),
                ...(started.childId ? { childId: started.childId } : {}),
                childName: started.name,
                status: 'dispatched',
                escalatedFrom,
                attempts,
              })
              return {
                ok: true,
                mode: 'dsh-subagent',
                runId,
                tier: tierName,
                domain: classification.domain,
                backend: 'dsh',
                route: `${candidate.provider}/${candidate.model}`,
                childName: started.name,
                ...(started.childId ? { childId: started.childId } : {}),
                escalatedFrom,
              }
            } catch (err) {
              const msg = describeThrown(err)
              store.recordFailure(candidate.key, msg)
              attempts.push({ key: candidate.key, error: msg })
              continue
            }
          }

          // External CLI candidate (with automatic Git worktree protection if another write task is active in baseCwd)
          let wt = null
          let runCwd = baseCwd
          let autoIsolatedWorktree = false
          const isWriteMode = permissionMode !== 'read-only'
          const activeCount = activeWriteDirs.get(baseCwd) ?? 0
          let wantWorktree = args.use_worktree === true
          if (!wantWorktree && isWriteMode && activeCount > 0) {
            const repoRoot = await getRepoRoot(baseCwd)
            if (repoRoot) {
              wantWorktree = true
              autoIsolatedWorktree = true
            }
          }
          if (wantWorktree) {
            try {
              wt = await createIsolatedWorktree({ cwd: baseCwd, runId })
              runCwd = wt.effectiveCwd || wt.worktreePath
            } catch (wtErr) {
              return { ok: false, error: describeThrown(wtErr) }
            }
          }

          const effectivePrompt = escalatedFrom
            ? `[Escalated from ${escalatedFrom} after earlier failure; please verify assumptions carefully]\n\n${args.prompt}`
            : args.prompt

          if (isWriteMode && !wt) activeWriteDirs.set(baseCwd, activeCount + 1)
          let res
          try {
            onProgress?.(`Running ${candidate.backend}${candidate.model ? ` (${candidate.model})` : ''}…`)
            res = await executeCliAgent({
              backend: candidate.backend,
              prompt: effectivePrompt,
              cwd: runCwd,
              model: candidate.model,
              effort: candidate.effort,
              permissionMode,
              timeoutMs,
              signal,
              onProgress: (ev) => onProgress?.(ev.text),
            })
          } finally {
            if (isWriteMode && !wt) {
              const cur = activeWriteDirs.get(baseCwd) ?? 1
              if (cur <= 1) activeWriteDirs.delete(baseCwd)
              else activeWriteDirs.set(baseCwd, cur - 1)
            }
          }

          if (res.ok) {
            store.recordSuccess(candidate.key)
            store.recordRouteMetric(candidate.key, {
              ok: true,
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
            })
            let worktreeDiff = wt ? await inspectWorktreeDiff(wt) : null
            let persistedWt = wt
            // Auto-clean unused worktree when no edits or commits were produced
            if (wt && worktreeDiff && !worktreeDiff.error && !worktreeDiff.dirty && !worktreeDiff.aheadCount) {
              await cleanupIsolatedWorktree({ ...wt, deleteBranch: true }).catch(() => {})
              worktreeDiff = { ...worktreeDiff, cleaned: true }
              persistedWt = null
            }
            const safeText = typeof res.text === 'string' ? res.text : ''
            store.upsertRun({
              runId,
              description: args.description,
              tier: tierName,
              domain: classification.domain,
              backend: candidate.backend,
              routeKey: candidate.key,
              model: res.resolvedModel || candidate.model || null,
              cwd: baseCwd,
              worktree: persistedWt,
              ...(persistedWt === null && wt ? { worktreeCleaned: true } : {}),
              sessionId: res.sessionId ?? null,
              status: 'completed',
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
              usage: res.usage ?? null,
              escalatedFrom,
              summary: safeText.slice(0, 500),
            })
            return {
              ok: true,
              mode: 'cli',
              runId,
              tier: tierName,
              domain: classification.domain,
              backend: candidate.backend,
              model: res.resolvedModel || candidate.model || null,
              requestedModel: res.requestedModel || null,
              sessionId: res.sessionId ?? null,
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
              usage: res.usage ?? null,
              worktreeDiff,
              ...(autoIsolatedWorktree ? { autoIsolatedWorktree: true } : {}),
              escalatedFrom,
              output: safeText,
            }
          }

          // Candidate failed
          store.recordFailure(candidate.key, res.error || 'CLI execution failed')
          store.recordRouteMetric(candidate.key, { ok: false, durationMs: res.durationMs })
          attempts.push({ key: candidate.key, error: res.error || 'CLI execution failed' })
          if (wt) {
            const diff = await inspectWorktreeDiff(wt)
            if (!diff.dirty && !diff.aheadCount) {
              await cleanupIsolatedWorktree({ ...wt, deleteBranch: true })
            }
          }
        }

        return { ok: false, attempts, error: attempts.map(a => `${a.key}: ${a.error}`).join(' | ') }
      }

      const runFullAttempt = async ({ signal, onProgress } = {}) => {
        let outcome = await tryTier(classification.tier, null, { signal, onProgress })
        if (!outcome.ok && allowEscalate && !signal?.aborted) {
          const escTier = cfg.tiers[classification.tier]?.escalateTo ?? nextEscalationTier(classification.tier)
          if (escTier) {
            outcome = await tryTier(escTier, classification.tier, { signal, onProgress })
          }
        }
        return outcome
      }

      if (wantBackground) {
        const peekPlan = await buildCandidates({
          ctx,
          caller,
          tier: classification.tier,
          preferBackend,
          policies: cfg.tiers,
          store,
        })
        const firstCand = peekPlan.candidates[0]
        if (!firstCand || firstCand.kind !== 'dsh') {
          store.upsertRun({
            runId,
            description: args.description,
            tier: classification.tier,
            domain: classification.domain,
            backend: firstCand?.backend || preferBackend,
            model: firstCand?.model || null,
            cwd: baseCwd,
            status: 'queued',
            startedAt: Date.now(),
          })
          const jobSnap = queue.enqueue({
            runId,
            parentSessionId: caller.session?.id || caller.id,
            description: args.description,
            tier: classification.tier,
            backend: firstCand?.backend || preferBackend,
            execute: ({ signal, updateProgress }) => runFullAttempt({ signal, onProgress: updateProgress }),
            onUpdate: (job) => {
              store.upsertRun({
                runId,
                status: job.status,
                progress: job.progress,
              })
            },
            onDone: (job, outcome) => {
              if (!outcome?.ok && job.status !== 'completed') {
                store.upsertRun({
                  runId,
                  status: job.status === 'cancelled' ? 'cancelled' : 'failed',
                  error: outcome?.error || job.progress || 'async execution failed',
                  durationMs: job.elapsedMs,
                })
              }
              const summaryText = outcome?.ok
                ? (outcome.mode === 'dsh-subagent'
                    ? `[dsh-agent-router] Background run ${runId} handed off to DSH subagent "${outcome.childName}".`
                    : `[dsh-agent-router] Background CLI run ${runId} (${outcome.backend}${outcome.model ? '/' + outcome.model : ''}, ${outcome.tier}, ${outcome.durationMs}ms) completed.${outcome.worktreeDiff ? `\nWorktree branch: ${outcome.worktreeDiff.branch} (dirty=${outcome.worktreeDiff.dirty}, ahead=${outcome.worktreeDiff.aheadCount ?? 0})` : ''}\n\n${String(outcome.output || '').slice(0, 4000)}`)
                : `[dsh-agent-router] Background CLI run ${runId} (${classification.tier}) ${job.status}: ${outcome?.error || job.progress || 'unknown error'}`
              notifyParentAgent(caller, summaryText)
            },
          })
          return toLosslessJson({
            ok: true,
            mode: 'cli-async',
            runId,
            tier: classification.tier,
            domain: classification.domain,
            backend: firstCand?.backend || preferBackend,
            status: jobSnap.status,
            progress: jobSnap.progress,
          })
        }
      }

      let outcome = await runFullAttempt({ signal: exec.signal })

      if (!outcome.ok) {
        store.upsertRun({
          runId,
          description: args.description,
          tier: classification.tier,
          domain: classification.domain,
          backend: preferBackend,
          cwd: baseCwd,
          status: 'failed',
          error: outcome.error || 'routing failed',
        })
        return toLosslessJson({
          ok: false,
          mode: 'cli',
          runId,
          tier: classification.tier,
          backend: preferBackend,
          durationMs: 0,
          error: outcome.error || 'routing failed',
        })
      }

      return toLosslessJson(outcome)
    },
  })

  // 3. router_continue
  ctx.tools.register({
    name: CONTINUE_TOOL,
    description:
      'Continue an existing routed session (DSH subagent or local CLI claude/codex/gemini/opencode) using its recorded run_id or subagent name, preserving conversation thread and workspace/worktree.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['run_id', 'message'],
      properties: {
        run_id: { type: 'string', description: 'The runId returned by router_dispatch (or a DSH subagent name/id).' },
        message: { type: 'string', description: 'Follow-up instruction or steering message.' },
        timeout_ms: { type: 'integer', minimum: 5000, maximum: 1800000, description: 'Timeout for CLI continuation.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, val) => [{
        type: 'text',
        text: val.mode === 'dsh-subagent'
          ? `[${val.runId}] Continuation delivered to DSH subagent ${val.target} (resumed=${val.resumed}).`
          : `[${val.runId}] Continued ${val.backend} (${val.durationMs}ms)\n\n${val.ok ? val.output : `Error: ${val.error}`}`,
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const caller = exec.agent
      if (!caller) throw new Error(`${CONTINUE_TOOL} requires a calling agent`)

      const run = store.findRun(args.run_id)
      if (!run || run.backend === 'dsh') {
        const target = run?.childId || run?.childName || args.run_id
        const res = await continueDshChild(caller, target, args.message, exec.signal)
        if (run) {
          store.upsertRun({ runId: run.runId, childId: res.targetId, status: 'dispatched' })
        }
        return toLosslessJson({
          ok: true,
          mode: 'dsh-subagent',
          runId: run?.runId || args.run_id,
          target,
          resumed: res.resumed,
          messageId: res.messageId,
        })
      }

      if (!run.sessionId) {
        throw new Error(`Run "${run.runId}" (${run.backend}) has no recorded sessionId and cannot be resumed`)
      }

      const workCwd = run.worktree?.effectiveCwd || run.worktree?.worktreePath || run.cwd || callerCwd(caller)
      const res = await executeCliAgent({
        backend: run.backend,
        prompt: args.message,
        cwd: workCwd,
        model: run.model || undefined,
        resumeSessionId: run.sessionId,
        timeoutMs: args.timeout_ms ?? currentConfig().defaultTimeoutMs,
        signal: exec.signal,
      })

      const worktreeDiff = run.worktree ? await inspectWorktreeDiff(run.worktree) : null
      const safeText = typeof res.text === 'string' ? res.text : ''
      if (run.routeKey) {
        store.recordRouteMetric(run.routeKey, {
          ok: res.ok,
          durationMs: res.durationMs,
          costUsd: res.costUsd ?? null,
        })
      }
      store.upsertRun({
        runId: run.runId,
        sessionId: res.sessionId || run.sessionId,
        status: res.ok ? 'completed' : 'failed',
        durationMs: (run.durationMs || 0) + (res.durationMs || 0),
        error: res.ok ? null : (res.error || 'CLI continuation failed'),
        summary: res.ok ? safeText.slice(0, 500) : (run.summary ?? null),
      })

      return toLosslessJson({
        ok: res.ok,
        mode: 'cli',
        runId: run.runId,
        backend: run.backend,
        sessionId: res.sessionId || run.sessionId,
        durationMs: res.durationMs || 0,
        worktreeDiff,
        output: safeText,
        error: res.error ?? null,
      })
    },
  })

  // 4. router_status
  ctx.tools.register({
    name: STATUS_TOOL,
    description:
      'Inspect multi-agent router health, active background CLI jobs, effective config, Worktree diffs/merges, or cancel/cleanup tasks.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'runs', 'active_jobs', 'config', 'clear_cooldowns', 'cancel_run', 'inspect_worktree_diff', 'merge_worktree', 'cleanup_worktree', 'prune_worktrees'],
          description: 'Status action (default: overview).',
        },
        run_id: { type: 'string', description: 'Run id for worktree/cancel actions, or route key for clear_cooldowns.' },
        delete_branch: { type: 'boolean', description: 'Also delete the worktree branch on cleanup_worktree / prune_worktrees (default: false).' },
        strategy: { type: 'string', enum: ['squash', 'ff-only', 'merge'], description: 'Git merge strategy for merge_worktree (default: squash).' },
        commit_message: { type: 'string', description: 'Optional commit message for merge_worktree.' },
        cleanup: { type: 'boolean', description: 'Automatically remove worktree and branch after merge_worktree (default: true).' },
        max_bytes: { type: 'integer', minimum: 1024, maximum: 524288, description: 'Maximum diff bytes for inspect_worktree_diff (default: 32768).' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Number of recent runs to return (default: 15).' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, val) => [{ type: 'text', text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const action = args.action || 'overview'
      if (action === 'config') {
        return toLosslessJson({
          action,
          configSource: getConfigSource(),
          config: currentConfig(),
        })
      }
      if (action === 'active_jobs') {
        return toLosslessJson({ action, jobs: queue.listActive() })
      }
      if (action === 'cancel_run') {
        if (!args.run_id) throw new Error('cancel_run requires run_id')
        const res = queue.cancel(args.run_id, 'cancelled via router_status')
        if (res.cancelled) {
          store.upsertRun({ runId: args.run_id, status: 'cancelled', progress: 'cancelled via router_status' })
        }
        return toLosslessJson({ action, runId: args.run_id, ...res })
      }
      if (action === 'clear_cooldowns') {
        const cleared = store.clearCooldowns(args.run_id)
        return toLosslessJson({ action, cleared })
      }
      if (action === 'inspect_worktree_diff') {
        if (!args.run_id) throw new Error('inspect_worktree_diff requires run_id')
        const run = store.findRun(args.run_id)
        if (!run?.worktree) throw new Error(`No worktree recorded for run "${args.run_id}"`)
        const diff = await readWorktreePatch(run.worktree, { maxBytes: args.max_bytes })
        return toLosslessJson({ action, runId: run.runId, ...diff })
      }
      if (action === 'merge_worktree') {
        if (!args.run_id) throw new Error('merge_worktree requires run_id')
        const run = store.findRun(args.run_id)
        if (!run?.worktree) throw new Error(`No worktree recorded for run "${args.run_id}"`)
        const res = await mergeIsolatedWorktree(run.worktree, {
          strategy: args.strategy,
          commitMessage: args.commit_message,
          cleanup: args.cleanup !== false,
        })
        if (res.merged) {
          store.upsertRun({
            runId: run.runId,
            mergedAt: Date.now(),
            mergeCommit: res.mergeCommit,
            ...(res.cleaned ? { worktreeCleaned: true } : {}),
          })
        } else if (res.cleaned) {
          store.upsertRun({ runId: run.runId, worktreeCleaned: true })
        }
        return toLosslessJson({ action, runId: run.runId, ...res })
      }
      if (action === 'cleanup_worktree') {
        if (!args.run_id) throw new Error('cleanup_worktree requires run_id')
        const run = store.findRun(args.run_id)
        if (!run?.worktree) throw new Error(`No worktree recorded for run "${args.run_id}"`)
        await cleanupIsolatedWorktree({ ...run.worktree, deleteBranch: args.delete_branch === true })
        store.upsertRun({ runId: run.runId, worktreeCleaned: true })
        return toLosslessJson({ action, runId: run.runId, cleaned: true, branchDeleted: args.delete_branch === true })
      }
      if (action === 'prune_worktrees') {
        const cleaned = []
        for (const run of store.listRuns(200)) {
          if (run.worktree && !run.worktreeCleaned && run.status !== 'dispatched' && run.status !== 'running' && run.status !== 'queued') {
            await cleanupIsolatedWorktree({ ...run.worktree, deleteBranch: args.delete_branch === true }).catch(() => {})
            store.upsertRun({ runId: run.runId, worktreeCleaned: true })
            cleaned.push(run.runId)
          }
        }
        return toLosslessJson({ action, cleanedCount: cleaned.length, cleaned })
      }
      if (action === 'runs') {
        return toLosslessJson({ action, runs: store.listRuns(args.limit ?? 15) })
      }
      return toLosslessJson({
        action: 'overview',
        configSource: getConfigSource(),
        localClis: probeLocalClis(),
        cliModels: discoverCliModels(),
        subagentModelSelection: readSubagentModelSelectionStatus(ctx),
        costMeter: await readCostMeterSnapshot(ctx),
        cooldowns: store.activeCooldowns(),
        activeJobs: queue.listActive(),
        routeMetrics: store.getRouteMetrics(),
        stats: store.stats(),
        recentRuns: store.listRuns(args.limit ?? 10),
        tierSummary: Object.fromEntries(
          TIERS.map((t) => {
            const cur = currentConfig().tiers[t]
            return [t, { label: cur.label, preferBackend: cur.preferBackend, escalateTo: cur.escalateTo }]
          }),
        ),
      })
    },
  })

  // Inject concise orchestration & difficulty-routing guidance when router_dispatch is visible
  const sectionOrder = typeof ctx.systemPrompt?.getSectionOrder === 'function'
    ? (ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT') ?? 2800) + 10
    : 2810
  ctx.systemPrompt.section({
    name: 'tool:agent_router',
    order: sectionOrder,
    text: (context) => {
      const visible = context.scope === undefined
        ? ctx.tools.get(DISPATCH_TOOL)
        : ctx.tools.get(DISPATCH_TOOL, context.scope, context.toolSet)
      if (visible === undefined) return ''
      return [
        'Multi-agent difficulty routing (`router_plan`, `router_dispatch`, `router_continue`, `router_status`):',
        '- Route subtasks by complexity: T1 (search/summary/light) -> fast flash models; T2 (scoped coding/tests) -> coding models/Codex; T3 (architecture/complex debug) -> frontier models/Claude Opus; T4 (independent review/audit) -> heterogeneous cross-family reviewer.',
        '- For parallel write tasks via external CLIs, set `use_worktree: true` (or `background: true` for non-blocking execution); inspect diffs with `router_status({ action: "inspect_worktree_diff" })` and merge cleanly via `merge_worktree`.',
        '- Reuse existing CLI or subagent context with `router_continue` instead of restarting from scratch.',
      ].join('\n')
    },
  })

  // Expose Typert RPC service so the Plugin Detail page (client.js) can view & edit live routing rules
  const rpcService = {
    async getState() {
      const config = currentConfig()
      return {
        config,
        configSource: getConfigSource(),
        hasCustomOverride: getConfigSource() !== 'default',
        hasLegacyOverride: store.getConfig() !== null && canUseProfileEditor() !== null,
        catalog: await listDetailedCatalog(ctx),
        localClis: probeLocalClis(),
        cliModels: discoverCliModels(),
        subagentModelSelection: readSubagentModelSelectionStatus(ctx),
        costMeter: await readCostMeterSnapshot(ctx),
        cooldowns: store.activeCooldowns(),
        activeJobs: queue.listActive(),
        routeMetrics: store.getRouteMetrics(),
        stats: store.stats(),
        recentRuns: store.listRuns(15),
      }
    },
    async saveConfig(args) {
      return saveRouterConfig(args?.config ?? args)
    },
    async resetConfig() {
      return resetRouterConfig()
    },
    async importLegacyConfig() {
      const legacy = store.getConfig()
      if (!legacy) return { ok: false, error: 'No legacy state.json config found' }
      return saveRouterConfig(legacy)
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
      const classification = classifyTask({ task, tier: args?.tier, domain: args?.domain })
      const plan = await buildCandidates({
        ctx,
        caller: null,
        tier: classification.tier,
        preferBackend: args?.prefer_backend || cfg.preferBackend,
        policies: cfg.tiers,
        store,
      })
      const costSnap = await readCostMeterSnapshot(ctx)
      const adjusted = applyEcosystemPolicies(plan.candidates, {
        tier: classification.tier,
        costSnap,
        contextSnap: { available: false },
        cfg,
        routeMetrics: store.getRouteMetrics(),
      })
      return toLosslessJson({
        classification,
        policyLabel: cfg.tiers[classification.tier]?.label || classification.tier,
        candidates: adjusted.candidates.map(c => ({
          kind: c.kind,
          key: c.key,
          ...(c.note ? { note: c.note } : {}),
        })),
        cooled: plan.cooled.map(c => ({ key: c.key, remainingMs: c.cooldownRemainingMs })),
        ecosystemNotes: adjusted.notes,
      })
    },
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
