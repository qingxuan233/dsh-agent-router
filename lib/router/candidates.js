/**
 * Build the ordered candidate route chain for a tier and backend preference.
 * @module dsh-agent-router/lib/router/candidates
 */

import { recommendCatalogRoutes } from '../classifier.js'
import { SUPPORTED_CLIS, probeLocalClis } from '../cli-runners.js'
import { routeKey } from '../ledger.js'
import { sortedNormalTiers, tierBand } from '../tier-presets.js'
import {
  discoverLiveDshCatalog,
  isDshRouteAllowed,
  readParentRoute,
  readSessionModelPolicy,
  readSubagentModelSelectionStatus,
} from './catalog.js'
import { selectCliCandidates } from './cli-select.js'
import { isLocalProviderId, resolveLocalModelRoutes } from './local-models.js'

/**
 * Build ordered candidate list for a tier & backend preference.
 * @param {{
 *   ctx: any,
 *   caller: any,
 *   tier: string,
 *   preferBackend?: string,
 *   policies: any,
 *   store: any,
 *   cfg?: Record<string, any>,
 * }} options
 */
export async function buildCandidates({ ctx, caller, tier, preferBackend, policies, store, cfg }) {
  const policy = policies[tier] || sortedNormalTiers(policies)[0]?.[1] || policies.T2
  const band = tierBand(tier, policies)
  const catalog = await discoverLiveDshCatalog(ctx)
  const hostPolicy = readSubagentModelSelectionStatus(ctx)
  const sessionAllowlist = caller
    ? readSessionModelPolicy(caller)
    : (hostPolicy.enabled ? hostPolicy.allowedModels : null)
  const parentRoute = readParentRoute(caller)
  const localClis = probeLocalClis()
  const allowLocalModels = cfg?.allowLocalModels === true
  const selectionNotes = []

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
    const catalogArray = Array.from(catalog.providers.entries())
      // Local providers stay out of automatic discovery unless the user opted in.
      .filter(([id, entry]) => allowLocalModels || !isLocalProviderId(id, entry?.info))
      .map(([id, entry]) => ({
        id,
        models: entry.models ? Array.from(entry.models).map(mid => ({ id: mid })) : [],
      }))
    const recommended = recommendCatalogRoutes(catalogArray, { tier, tiers: policies, parentRoute })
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

  // Opt-in local models: only when explicitly enabled, and only routes the
  // current session policy would also accept for a normal DSH provider.
  const localModelRoutes = []
  if (allowLocalModels) {
    const configuredProviders = Array.isArray(cfg?.localProviders) ? cfg.localProviders : []
    const discovered = resolveLocalModelRoutes(catalog, { configured: configuredProviders, tier, band })
    for (const route of discovered) {
      const id = `${route.provider}/${route.model}`
      if (seenDsh.has(id)) continue
      if (!isDshRouteAllowed(route, catalog, sessionAllowlist, parentRoute)) {
        blockedDshRoutes.push({ route: id, reason: 'local model blocked by current subagent model policy' })
        continue
      }
      seenDsh.add(id)
      localModelRoutes.push(route)
    }
    if (localModelRoutes.length > 0) {
      // Cheap/local work benefits T1–T2; keep frontier tiers ahead of local models.
      const insertAt = band === 'light' || band === 'standard' ? 0 : dshCandidates.length
      dshCandidates.splice(insertAt, 0, ...localModelRoutes)
      selectionNotes.push(`local-models: ${localModelRoutes.length} opt-in local route(s) included for ${tier}`)
    } else {
      selectionNotes.push('local-models: enabled, but no enumerable local provider/model was found in ctx.llm')
    }
  }

  const cliSelection = cfg?.cliSelection === 'adaptive' ? 'adaptive' : 'static'
  const cliPick = selectCliCandidates({
    entries: policy.cli || [],
    localClis,
    tier,
    band,
    cliSelection,
    routeMetrics: typeof store?.getRouteMetrics === 'function' ? store.getRouteMetrics() : {},
  })
  const cliCandidates = cliPick.candidates
  selectionNotes.push(...cliPick.notes)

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
    if (band === 'heavy' || band === 'review') {
      const maxLen = Math.max(dshCandidates.length, cliCandidates.length)
      for (let i = 0; i < maxLen; i++) {
        if (dshCandidates[i]) ordered.push(dshCandidates[i])
        if (cliCandidates[i]) ordered.push(cliCandidates[i])
      }
    } else if (band === 'light' && parentFallbackUsed && cliCandidates.length > 0) {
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
    localModelsEnabled: allowLocalModels,
    localModelRoutes,
    cliSelection,
    selectionNotes,
    subagentModelSelectionEnabled: sessionAllowlist !== null,
    parentFallbackUsed,
  }
}
