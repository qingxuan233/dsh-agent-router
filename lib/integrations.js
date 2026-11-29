/**
 * Optional runtime integrations with `dsh-cost-meter` and `dsh-context` / session telemetry.
 * Strictly feature-detected and fail-safe: works identically when neither sibling plugin is installed.
 * @module dsh-agent-router/lib/integrations
 */

/**
 * Determine whether current Beijing time (UTC+8) falls inside configured peak windows.
 * @param {Array<{start:number,end:number}>} windows
 * @param {string[]} [holidays]
 * @param {number} [nowMs]
 */
export function isPeakWindowNow(windows, holidays = [], nowMs = Date.now()) {
  if (!Array.isArray(windows) || windows.length === 0) return false
  // Convert to UTC+8 clock
  const bj = new Date(nowMs + 8 * 3600_000)
  const day = bj.getUTCDay() // 0=Sun, 6=Sat
  if (day === 0 || day === 6) return false
  const dateKey = bj.toISOString().slice(0, 10)
  if (Array.isArray(holidays) && holidays.includes(dateKey)) return false
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
  const hour = bj.getUTCHours()
  return windows.some((w) => {
    const start = Number(w?.start)
    const end = Number(w?.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false
    // dsh-cost-meter stores either hours (e.g. 9..12 or 8.5..16.5) or minutes (>= 24)
    if (start <= 24 && end <= 24) {
      return hour >= start && hour < end
    }
    return mins >= start && mins < end
  })
}

/**
 * Read budget, today/month spend, and peak status from `dsh-cost-meter` if installed.
 * Uses `getLocalState()` so it never blocks on slow remote balance/quota HTTP calls.
 * @param {any} ctx
 */
export async function readCostMeterSnapshot(ctx) {
  const costMeter = ctx?.get?.('costMeter')
  if (!costMeter) return { available: false }
  try {
    const fn = typeof costMeter.getLocalState === 'function'
      ? () => costMeter.getLocalState()
      : (typeof costMeter.getState === 'function' ? () => costMeter.getState() : null)
    if (!fn) return { available: false }

    const state = await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('costMeter timeout')), 1500)),
    ])
    if (!state || typeof state !== 'object') return { available: false }

    const cfg = state.config || {}
    const budgetCfg = cfg.budget || {}
    const amount = Number(budgetCfg.amount ?? 0)
    const used = Number(state.budgetUsed ?? 0)
    const enabled = budgetCfg.enabled === true && amount > 0
    const ratio = enabled ? used / amount : 0
    const isPeak = cfg.peakEnabled === true
      ? isPeakWindowNow(cfg.peakWindows, cfg.peakHolidays)
      : false

    return {
      available: true,
      currency: cfg.currency || 'USD',
      symbol: cfg.symbol || '$',
      todayCost: Number(state.today?.cost ?? 0),
      monthCost: Number(state.month?.cost ?? 0),
      budget: {
        enabled,
        period: budgetCfg.period || 'month',
        amount,
        used,
        ratio,
        nearLimit: enabled && ratio >= 0.85 && ratio < 1,
        exhausted: enabled && ratio >= 1,
      },
      peak: {
        enabled: cfg.peakEnabled === true,
        isPeak,
      },
    }
  } catch {
    return { available: false }
  }
}

/**
 * Estimate current caller context pressure from its latest session usage event.
 * Matches `dsh-context`'s billed-token accounting (`inputTokens + cacheReadTokens + cacheWriteTokens`).
 * @param {any} agent
 * @param {any} ctx
 */
export async function readContextPressure(agent, ctx) {
  if (!agent?.session) return { available: false }
  try {
    // Prefer DSH's own tokenMeter replay service when mounted
    const tokenMeter = ctx?.get?.('tokenMeter')
    if (tokenMeter && typeof tokenMeter.contextPressure === 'function') {
      try {
        const p = tokenMeter.contextPressure(agent.session)
        const usedTokens = Number(p?.pressureTokens ?? 0)
        const contextWindow = Number(p?.contextWindow ?? 0)
        if (usedTokens > 0) {
          const ratio = contextWindow > 0 ? usedTokens / contextWindow : null
          return {
            available: true,
            usedTokens,
            contextWindow: contextWindow || null,
            ratio,
            high: ratio !== null && ratio >= 0.65,
            critical: ratio !== null && ratio >= 0.82,
          }
        }
      } catch {}
    }

    const events = agent.session.snapshotEvents?.()
    if (!Array.isArray(events)) return { available: false }
    let latestUsage = null
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (ev?.type === 'assistant/message' && ev.data?.usage) {
        latestUsage = ev.data.usage
        break
      }
    }
    if (!latestUsage) return { available: false }

    const usedTokens = Number(latestUsage.inputTokens ?? 0)
      + Number(latestUsage.cacheReadTokens ?? 0)
      + Number(latestUsage.cacheWriteTokens ?? 0)
      + Number(latestUsage.outputTokens ?? 0)

    const liveHeader = agent?.session?.requestHeader?.()?.config
    let contextWindow = Number(agent?.model?.contextWindow ?? agent?.session?.header?.contextWindow ?? 0)
    if (!contextWindow) {
      const opts = liveHeader || agent?.agentOptions || agent?.options || agent?.session?.header?.agentOptions
      const llm = ctx?.get?.('llm')
      if (opts?.provider && opts?.model && typeof llm?.resolveModelInfo === 'function') {
        try {
          const info = await llm.resolveModelInfo(opts.provider, opts.model)
          contextWindow = Number(info?.contextWindow ?? info?.context?.contextWindow ?? 0)
        } catch {}
      }
    }

    const ratio = contextWindow > 0 ? usedTokens / contextWindow : null
    return {
      available: true,
      usedTokens,
      contextWindow: contextWindow || null,
      ratio,
      high: ratio !== null && ratio >= 0.65,
      critical: ratio !== null && ratio >= 0.82,
    }
  } catch {
    return { available: false }
  }
}

/**
 * Determine whether a candidate route uses DeepSeek official/DeepSeek-family API pricing.
 * @param {{ kind?: string, provider?: string, model?: string }} candidate
 */
export function isDeepSeekFamilyRoute(candidate) {
  if (!candidate || candidate.kind !== 'dsh') return false
  const p = String(candidate.provider || '').toLowerCase()
  const m = String(candidate.model || '').toLowerCase()
  return p.includes('deepseek') || m.includes('deepseek')
}
