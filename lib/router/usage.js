/**
 * Tier-level usage aggregation for runs dispatched by this plugin.
 *
 * Only records in this plugin's own ledger are counted; sibling plugins such as
 * dsh-cost-meter keep their own totals, so the two views never double-count.
 *
 * @module dsh-agent-router/lib/router/usage
 */

const TOKEN_FIELDS = Object.freeze({
  inputTokens: ['input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens'],
  outputTokens: ['output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens'],
  cachedTokens: ['cached_input_tokens', 'cache_read_input_tokens', 'cacheReadTokens', 'cachedTokens'],
  reasoningTokens: ['reasoning_output_tokens', 'reasoningTokens'],
})

function pickTokenCount(usage, fields) {
  if (!usage || typeof usage !== 'object') return 0
  for (const field of fields) {
    const value = Number(usage[field])
    if (Number.isFinite(value) && value > 0) return value
  }
  return 0
}

function emptyBucket() {
  return {
    runs: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    running: 0,
    escalated: 0,
    durationMs: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
  }
}

function addRun(bucket, run) {
  bucket.runs += 1
  if (run.status === 'completed') bucket.completed += 1
  else if (run.status === 'failed') bucket.failed += 1
  else if (run.status === 'cancelled') bucket.cancelled += 1
  else if (run.status === 'queued' || run.status === 'dispatched' || run.status === 'running') bucket.running += 1
  if (run.escalatedFrom) bucket.escalated += 1
  bucket.durationMs += Number(run.durationMs) || 0
  bucket.costUsd += Number(run.costUsd) || 0
  for (const key of Object.keys(TOKEN_FIELDS)) {
    bucket[key] += pickTokenCount(run.usage, TOKEN_FIELDS[key])
  }
}

function finalize(bucket) {
  return { ...bucket, costUsd: Number(bucket.costUsd.toFixed(6)) }
}

/**
 * Aggregate ledger runs by tier.
 * @param {Array<Record<string, any>>} runs
 */
export function summarizeUsage(runs) {
  const byTier = {}
  const totals = emptyBucket()
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run !== 'object') continue
    const tier = typeof run.tier === 'string' && run.tier ? run.tier : 'unknown'
    if (!byTier[tier]) byTier[tier] = emptyBucket()
    addRun(byTier[tier], run)
    addRun(totals, run)
  }
  const rows = Object.keys(byTier).sort().map(tier => ({ tier, ...finalize(byTier[tier]) }))
  return { rows, totals: finalize(totals) }
}

function csvCell(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

const CSV_COLUMNS = [
  'tier', 'runs', 'completed', 'failed', 'cancelled', 'running', 'escalated',
  'duration_ms', 'cost_usd', 'input_tokens', 'output_tokens', 'cached_tokens', 'reasoning_tokens',
]

/**
 * Render a summary as CSV (header plus one row per tier and a totals row).
 * @param {ReturnType<typeof summarizeUsage>} summary
 */
export function usageToCsv(summary) {
  const lines = [CSV_COLUMNS.join(',')]
  const rowOf = (tier, bucket) => [
    tier, bucket.runs, bucket.completed, bucket.failed, bucket.cancelled, bucket.running,
    bucket.escalated, bucket.durationMs, bucket.costUsd, bucket.inputTokens,
    bucket.outputTokens, bucket.cachedTokens, bucket.reasoningTokens,
  ].map(csvCell).join(',')
  for (const row of summary.rows) lines.push(rowOf(row.tier, row))
  lines.push(rowOf('total', summary.totals))
  return lines.join('\n')
}
