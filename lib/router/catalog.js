/**
 * Live DSH catalog, session model policy, and route reachability helpers.
 * @module dsh-agent-router/lib/router/catalog
 */

export function readSessionModelPolicy(agent) {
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

export function readParentRoute(agent) {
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

export function readSubagentModelSelectionStatus(ctx) {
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

export async function discoverLiveDshCatalog(ctx) {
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

export function isDshRouteAllowed(route, catalog, sessionAllowlist, parentRoute) {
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

export async function listDetailedCatalog(ctx) {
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
