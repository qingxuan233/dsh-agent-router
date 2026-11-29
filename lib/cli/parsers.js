/**
 * Structured output parsers and permission-mode mappings for each local CLI backend.
 * @module dsh-agent-router/lib/cli/parsers
 */

/**
 * Parse `claude -p --output-format json` output.
 * @param {string} stdout
 */
export function parseClaudeOutput(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) return { ok: false, error: 'empty claude output' }
  try {
    const parsed = JSON.parse(trimmed)
    const item = Array.isArray(parsed)
      ? parsed.findLast(x => x && x.type === 'result') ?? parsed.at(-1)
      : parsed
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'unexpected claude JSON payload' }
    }
    const isErr = Boolean(item.is_error) || (item.subtype && item.subtype !== 'success')
    const text = typeof item.result === 'string'
      ? item.result
      : (Array.isArray(item.errors) ? item.errors.join('; ') : trimmed)
    const usedModels = item.modelUsage && typeof item.modelUsage === 'object' ? Object.keys(item.modelUsage) : []
    return {
      ok: !isErr && Boolean(text.trim()),
      text,
      sessionId: item.session_id || item.sessionId || null,
      resolvedModel: usedModels[0] || item.model || null,
      costUsd: typeof item.total_cost_usd === 'number' ? item.total_cost_usd : null,
      usage: item.usage || null,
      error: isErr ? (text || item.subtype || 'claude run failed') : null,
    }
  } catch {
    return { ok: true, text: trimmed, sessionId: null, costUsd: null, usage: null, error: null }
  }
}

/**
 * Parse `codex exec --json` JSONL events (with optional `-o` last-message file).
 * @param {string} stdout
 * @param {string|null} [lastMsgText]
 */
export function parseCodexOutput(stdout, lastMsgText = null) {
  let sessionId = null
  const messages = []
  let usage = null
  let error = null
  let resolvedModel = null
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const ev = JSON.parse(line)
      if (ev.type === 'thread.started' && ev.thread_id) {
        sessionId = ev.thread_id
      } else if (!resolvedModel && typeof ev.model === 'string') {
        resolvedModel = ev.model
      } else if (ev.type === 'item.completed' && ev.item) {
        if ((ev.item.type === 'agent_message' || ev.item.type === 'message') && typeof ev.item.text === 'string') {
          messages.push(ev.item.text)
        }
      } else if (ev.type === 'turn.completed' && ev.usage) {
        usage = ev.usage
      } else if (ev.type === 'turn.failed' || ev.type === 'error') {
        error = ev.message || ev.error?.message || JSON.stringify(ev)
      }
    } catch {
      // Ignore non-JSON lines (e.g. startup warnings)
    }
  }
  const text = (lastMsgText && lastMsgText.trim()) || messages.at(-1) || ''
  return {
    ok: !error && Boolean(text.trim()),
    text,
    sessionId,
    resolvedModel,
    costUsd: null,
    usage,
    error: error || (!text.trim() ? 'empty codex response' : null),
  }
}

/**
 * Parse `gemini -p ... --output-format json` output.
 * @param {string} stdout
 */
export function parseGeminiOutput(stdout) {
  const idx = stdout.indexOf('{')
  const candidate = idx >= 0 ? stdout.slice(idx).trim() : stdout.trim()
  if (!candidate) return { ok: false, error: 'empty gemini output' }
  try {
    const parsed = JSON.parse(candidate)
    if (parsed.error) {
      return {
        ok: false,
        text: parsed.response || '',
        sessionId: parsed.session_id || null,
        costUsd: null,
        usage: parsed.stats || null,
        error: typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || JSON.stringify(parsed.error)),
      }
    }
    const text = typeof parsed.response === 'string' ? parsed.response : ''
    const gemModels = parsed.stats?.models && typeof parsed.stats.models === 'object' ? Object.keys(parsed.stats.models) : []
    return {
      ok: Boolean(text.trim()),
      text,
      sessionId: parsed.session_id || null,
      resolvedModel: gemModels[0] || null,
      costUsd: null,
      usage: parsed.stats || null,
      error: text.trim() ? null : 'empty gemini response',
    }
  } catch {
    return { ok: true, text: stdout.trim(), sessionId: null, costUsd: null, usage: null, error: null }
  }
}

/**
 * Parse `agy -p ... --output-format json` single-envelope output.
 * @param {string} stdout
 */
export function parseAntigravityOutput(stdout) {
  const trimmed = stdout.trim()
  if (!trimmed) return { ok: false, error: 'empty antigravity output' }
  const idx = trimmed.indexOf('{')
  const candidate = idx >= 0 ? trimmed.slice(idx).trim() : trimmed
  try {
    const parsed = JSON.parse(candidate)
    const status = typeof parsed.status === 'string' ? parsed.status.toUpperCase() : ''
    const text = typeof parsed.response === 'string'
      ? parsed.response
      : (parsed.structured_output ? JSON.stringify(parsed.structured_output) : '')
    const isErr = Boolean(parsed.error) || (status && status !== 'SUCCESS')
    return {
      ok: !isErr && Boolean(text.trim()),
      text,
      sessionId: parsed.conversation_id || null,
      resolvedModel: parsed.model || null,
      costUsd: null,
      usage: parsed.usage || null,
      error: isErr
        ? (parsed.error || status || 'antigravity run failed')
        : (text.trim() ? null : 'empty antigravity response'),
    }
  } catch {
    return { ok: true, text: trimmed, sessionId: null, costUsd: null, usage: null, error: null }
  }
}

/**
 * Parse `opencode run --format json` JSONL events.
 * @param {string} stdout
 */
export function parseOpencodeOutput(stdout) {
  let sessionId = null
  const chunks = []
  let error = null
  let sawJsonEvent = false
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const ev = JSON.parse(line)
      sawJsonEvent = true
      if (!sessionId && (ev.sessionID || ev.sessionId)) {
        sessionId = ev.sessionID || ev.sessionId
      }
      if (ev.type === 'text' && ev.part && typeof ev.part.text === 'string') {
        chunks.push(ev.part.text)
      } else if (ev.type === 'message' && typeof ev.text === 'string') {
        chunks.push(ev.text)
      } else if (ev.type === 'error') {
        error = ev.error?.message || ev.message || JSON.stringify(ev)
      }
    } catch {
      // ignore non-JSON diagnostic lines
    }
  }
  const text = chunks.join('') || (sawJsonEvent ? '' : stdout.trim())
  return {
    ok: !error && Boolean(text.trim()),
    text,
    sessionId,
    costUsd: null,
    usage: null,
    error: error || (!text.trim() ? 'empty opencode response' : null),
  }
}

export function mapClaudePermission(mode) {
  if (mode === 'read-only') return 'plan'
  if (mode === 'auto') return 'bypassPermissions'
  return 'acceptEdits'
}

export function mapCodexSandbox(mode) {
  if (mode === 'read-only') return 'read-only'
  if (mode === 'auto') return 'danger-full-access'
  return 'workspace-write'
}

export function mapGeminiApproval(mode) {
  if (mode === 'read-only') return 'default'
  if (mode === 'auto') return 'yolo'
  return 'auto_edit'
}

export function extractProgressLine(backend, chunkText) {
  const lines = chunkText.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line) continue
    if (line.startsWith('{')) {
      try {
        const ev = JSON.parse(line)
        if (ev.type === 'item.completed' && ev.item?.type) {
          return `${backend}: ${ev.item.type}`
        }
        if (ev.type === 'tool_use' || ev.type === 'step_start') {
          return `${backend}: ${ev.type}${ev.name ? ` (${ev.name})` : ''}`
        }
        if (ev.type === 'text' && ev.part?.text) {
          return ev.part.text.trim().slice(0, 120)
        }
      } catch {}
    } else if (line.length > 3) {
      return line.slice(0, 120)
    }
  }
  return null
}
