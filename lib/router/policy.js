/**
 * Ecosystem-aware candidate re-ranking (adaptive EWMA, peak pricing, budget guard,
 * context pressure hints).
 * @module dsh-agent-router/lib/router/policy
 */

import { isDeepSeekFamilyRoute } from '../integrations.js'
import { rankCandidatesWithMetrics } from '../ledger.js'

export function applyEcosystemPolicies(candidates, { tier, band, costSnap, contextSnap, cfg, routeMetrics, rotationOffset = 0 }) {
  const bandKey = band || (tier === 'T1' ? 'light' : (tier === 'T3' ? 'heavy' : (tier === 'T4' ? 'review' : 'standard')))
  const notes = []
  let ordered = candidates.slice()
  const strategy = cfg.rankingStrategy || 'healthy'

  const reorderDsh = (dshOrder) => {
    let cursor = 0
    ordered = ordered.map(c => (c.kind === 'cli' ? c : dshOrder[cursor++]))
  }

  // 0a. Explicit alternative ordering strategies.
  if (strategy === 'round-robin') {
    const dshOnly = ordered.filter(c => c.kind !== 'cli')
    if (dshOnly.length > 1) {
      const offset = ((rotationOffset % dshOnly.length) + dshOnly.length) % dshOnly.length
      reorderDsh([...dshOnly.slice(offset), ...dshOnly.slice(0, offset)])
      notes.push(`ranking: round-robin offset ${offset} for ${tier}`)
    }
  } else if (strategy === 'usage-lowest') {
    const dshOnly = ordered.filter(c => c.kind !== 'cli')
    if (dshOnly.length > 1) {
      const usageOf = (candidate) => {
        const metric = routeMetrics?.[candidate.key]
        return (Number(metric?.successCount) || 0) + (Number(metric?.failCount) || 0)
      }
      const sorted = dshOnly
        .map((candidate, index) => ({ candidate, index }))
        .sort((a, b) => (usageOf(a.candidate) - usageOf(b.candidate)) || (a.index - b.index))
        .map(entry => entry.candidate)
      reorderDsh(sorted)
      notes.push('ranking: usage-lowest (least historical runs first)')
    }
  } else if (cfg.adaptiveRanking !== false && routeMetrics) {
    // 0b. Adaptive EWMA latency & reliability re-ranking.
    // Explicit local-CLI order is authoritative (top-down); only DSH candidates
    // move, and CLI slots keep their relative positions.
    const dshOnly = ordered.filter(c => c.kind !== 'cli')
    if (dshOnly.length > 1) {
      const ranked = rankCandidatesWithMetrics(dshOnly, routeMetrics, { tier, band: bandKey, enabled: true })
      reorderDsh(ranked.candidates)
      for (const adj of ranked.adjustments) {
        notes.push(`adaptive-routing: ${adj}`)
      }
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
  if (cfg.budgetGuard && costSnap?.available && (costSnap.budget?.exhausted || (costSnap.budget?.nearLimit && bandKey === 'heavy'))) {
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
