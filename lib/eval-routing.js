/**
 * Offline routing evaluation over the local run ledger.
 *
 * Produces reproducible aggregates (success, latency, escalation, feedback) per
 * tier and backend. No prompt or output bodies are included.
 *
 * @module dsh-agent-router/lib/eval-routing
 */

function average(values) {
  const nums = values.filter(value => typeof value === 'number' && Number.isFinite(value))
  if (nums.length === 0) return null
  return Number((nums.reduce((sum, value) => sum + value, 0) / nums.length).toFixed(2))
}

function rate(part, total) {
  return total > 0 ? Number((part / total).toFixed(4)) : null
}

function emptyBucket() {
  return { total: 0, succeeded: 0, failed: 0, escalated: 0, durations: [], ratings: [] }
}

function finalize(bucket) {
  const { durations, ratings, ...rest } = bucket
  return {
    ...rest,
    successRate: rate(bucket.succeeded, bucket.total),
    avgDurationMs: average(durations),
    avgRating: average(ratings),
  }
}

/**
 * @param {Array<Record<string, any>>} runs
 * @param {{ limit?: number }} [opts]
 */
export function buildEvalReport(runs = [], { limit = 200 } = {}) {
  const slice = Array.isArray(runs) ? runs.slice(0, Math.max(1, limit)) : []
  const overall = emptyBucket()
  const byTier = {}
  const byBackend = {}

  for (const run of slice) {
    if (!run || typeof run !== 'object') continue
    const tier = run.tier || 'unknown'
    const backend = run.backend || 'unknown'
    const tierBucket = byTier[tier] || (byTier[tier] = emptyBucket())
    const backendBucket = byBackend[backend] || (byBackend[backend] = emptyBucket())
    const buckets = [overall, tierBucket, backendBucket]
    const rating = Number(run.quality?.rating)

    for (const bucket of buckets) {
      bucket.total += 1
      if (run.status === 'completed') bucket.succeeded += 1
      else if (run.status === 'failed' || run.status === 'cancelled') bucket.failed += 1
      if (run.escalatedFrom) bucket.escalated += 1
      if (typeof run.durationMs === 'number') bucket.durations.push(run.durationMs)
      if (Number.isFinite(rating) && rating > 0) bucket.ratings.push(rating)
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    sampleSize: slice.length,
    ...finalize(overall),
    escalationRate: rate(overall.escalated, overall.total),
    byTier: Object.fromEntries(Object.entries(byTier).map(([key, bucket]) => [key, finalize(bucket)])),
    byBackend: Object.fromEntries(Object.entries(byBackend).map(([key, bucket]) => [key, finalize(bucket)])),
  }
}

/**
 * Render a compact CSV suitable for pasting into a spreadsheet.
 * @param {ReturnType<typeof buildEvalReport>} report
 */
export function evalReportToCsv(report) {
  const lines = ['scope,key,total,succeeded,failed,escalated,success_rate,avg_duration_ms,avg_rating']
  lines.push([
    'overall', 'all', report.total, report.succeeded, report.failed, report.escalated,
    report.successRate ?? '', report.avgDurationMs ?? '', report.avgRating ?? '',
  ].join(','))
  for (const [tier, bucket] of Object.entries(report.byTier || {})) {
    lines.push([
      'tier', tier, bucket.total, bucket.succeeded, bucket.failed, bucket.escalated,
      bucket.successRate ?? '', bucket.avgDurationMs ?? '', bucket.avgRating ?? '',
    ].join(','))
  }
  for (const [backend, bucket] of Object.entries(report.byBackend || {})) {
    lines.push([
      'backend', backend, bucket.total, bucket.succeeded, bucket.failed, bucket.escalated,
      bucket.successRate ?? '', bucket.avgDurationMs ?? '', bucket.avgRating ?? '',
    ].join(','))
  }
  return lines.join('\n')
}
