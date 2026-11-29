/**
 * Local agent CLI discovery, Windows .cmd shim resolution, non-interactive
 * invocation, and structured JSON/JSONL output parsing for:
 *   - claude (Claude Code)
 *   - codex  (OpenAI Codex CLI)
 *   - gemini (Google Gemini CLI)
 *   - opencode (OpenCode CLI)
 *
 * @module dsh-agent-router/lib/cli-runners
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'

export const SUPPORTED_CLIS = ['claude', 'codex', 'gemini', 'opencode']

/**
 * Find an executable on PATH without launching an interactive shell.
 * @param {string} name
 * @returns {string|null}
 */
export function findOnPath(name) {
  const pathEnv = process.env.PATH || process.env.Path || ''
  const dirs = pathEnv.split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  const exts = process.platform === 'win32'
    ? ['.exe', '.cmd', '.bat', '']
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name.endsWith(ext) ? name : `${name}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/**
 * Resolve Windows npm `.cmd` wrapper scripts into direct binary/node spawns so
 * prompts with newlines, quotes, or non-ASCII text never pass through cmd.exe.
 * @param {string} binPath
 * @param {string[]} args
 * @returns {{ command: string, args: string[] }}
 */
export function resolveWindowsCmdShim(binPath, args) {
  if (process.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(binPath)) {
    return { command: binPath, args }
  }
  try {
    const dp0 = dirname(binPath)
    const content = readFileSync(binPath, 'utf8')
    // Pattern 1: "%dp0%\...\something.exe" %*
    const exeMatch = content.match(/"%dp0%\\([^"]+\.exe)"\s+%\*/i)
    if (exeMatch) {
      const exePath = resolve(dp0, exeMatch[1])
      if (existsSync(exePath)) return { command: exePath, args }
    }
    // Pattern 2: "%_prog%" "%dp0%\...\script.js" %*
    const jsMatch = content.match(/"%dp0%\\([^"]+\.(?:m?js|cjs))"\s+%\*/i)
    if (jsMatch) {
      const scriptPath = resolve(dp0, jsMatch[1])
      if (existsSync(scriptPath)) {
        const siblingNode = join(dp0, 'node.exe')
        const nodeBin = existsSync(siblingNode)
          ? siblingNode
          : (extname(process.execPath).toLowerCase() === '.exe' && /node\.exe$/i.test(process.execPath)
            ? process.execPath
            : (findOnPath('node') || 'node'))
        return { command: nodeBin, args: [scriptPath, ...args] }
      }
    }
  } catch {
    // Fall back to cmd.exe wrapper below
  }
  const comspec = process.env.ComSpec || 'cmd.exe'
  return { command: comspec, args: ['/d', '/s', '/c', binPath, ...args] }
}

/**
 * Probe which supported local CLIs are currently installed.
 * @returns {Record<string, { installed: boolean, path: string|null }>}
 */
export function probeLocalClis() {
  const result = {}
  for (const name of SUPPORTED_CLIS) {
    const path = findOnPath(name)
    result[name] = { installed: path !== null, path }
  }
  return result
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function stripJsonc(raw) {
  let out = ''
  let inString = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    const next = raw[i + 1]
    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false
        out += ch
      }
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    out += ch
  }
  // Remove trailing commas before } or ]
  return out.replace(/,\s*([}\]])/g, '$1')
}

export function safeReadJsonc(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf8')
    return JSON.parse(stripJsonc(raw))
  } catch {
    return null
  }
}

function safeReadText(filePath) {
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

/**
 * Discover each local CLI's configured default model and available model IDs
 * from local config files (without exposing credentials or API keys).
 * @param {string} [home]
 */
export function discoverCliModels(home = homedir()) {
  const out = {
    claude: { defaultModel: null, models: [] },
    codex: { defaultModel: null, providers: [], models: [] },
    gemini: { defaultModel: null, models: [] },
    opencode: { defaultModel: null, models: [] },
  }

  // 1. Claude Code (~/.claude/settings.json or CLAUDE_CONFIG_DIR)
  const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')
  const claudeCfg = safeReadJson(join(claudeDir, 'settings.json'))
  if (claudeCfg && typeof claudeCfg === 'object') {
    const seen = new Set()
    const pushClaude = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.claude.models.push(m.trim())
      }
    }
    if (typeof claudeCfg.model === 'string') {
      out.claude.defaultModel = claudeCfg.model
      pushClaude(claudeCfg.model)
    }
    const env = claudeCfg.env && typeof claudeCfg.env === 'object' ? claudeCfg.env : {}
    if (typeof env.EASYCLIPROXY_CLAUDE_CODE_MODEL_SETTINGS === 'string') {
      try {
        const list = JSON.parse(env.EASYCLIPROXY_CLAUDE_CODE_MODEL_SETTINGS)
        if (Array.isArray(list)) list.forEach(pushClaude)
      } catch {}
    }
    if (claudeCfg.modelSettings && typeof claudeCfg.modelSettings === 'object') {
      Object.keys(claudeCfg.modelSettings).forEach(pushClaude)
    }
    for (const k of ['ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL']) {
      if (typeof env[k] === 'string') pushClaude(env[k])
    }
    for (const alias of ['opus', 'sonnet', 'haiku']) pushClaude(alias)
  }

  // 2. Codex (~/.codex/config.toml or CODEX_HOME + cpa-gui-model-catalog.json / models_cache.json)
  const codexDir = process.env.CODEX_HOME || join(home, '.codex')
  const codexToml = safeReadText(join(codexDir, 'config.toml'))
  if (codexToml) {
    const seen = new Set()
    const pushCodex = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.codex.models.push(m.trim())
      }
    }
    const defModel = codexToml.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1]
    const defProv = codexToml.match(/^\s*model_provider\s*=\s*"([^"]+)"/m)?.[1]
    if (defModel) {
      out.codex.defaultModel = defProv ? `${defProv}/${defModel}` : defModel
      pushCodex(defModel)
    }
    const provMatches = codexToml.matchAll(/^\s*\[model_providers\.([A-Za-z0-9_-]+)\]/gm)
    for (const m of provMatches) {
      if (!out.codex.providers.includes(m[1])) out.codex.providers.push(m[1])
    }
    for (const file of ['cpa-gui-model-catalog.json', 'models_cache.json']) {
      const cat = safeReadJson(join(codexDir, file))
      const list = Array.isArray(cat?.models) ? cat.models : []
      for (const item of list.slice(0, 40)) {
        const slug = item?.slug || item?.id
        if (typeof slug === 'string') pushCodex(slug)
      }
    }
  }

  // 3. Gemini CLI (~/.gemini/settings.json or GEMINI_CLI_HOME)
  const geminiDir = process.env.GEMINI_CLI_HOME ? join(process.env.GEMINI_CLI_HOME, '.gemini') : join(home, '.gemini')
  const geminiCfg = safeReadJson(join(geminiDir, 'settings.json'))
  if (geminiCfg && typeof geminiCfg === 'object') {
    const seen = new Set()
    const pushGemini = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.gemini.models.push(m.trim())
      }
    }
    if (typeof geminiCfg.model === 'string') {
      out.gemini.defaultModel = geminiCfg.model
      pushGemini(geminiCfg.model)
    }
    for (const alias of ['auto', 'pro', 'flash', 'flash-lite']) pushGemini(alias)
  }

  // 4. OpenCode (OPENCODE_CONFIG, XDG_CONFIG_HOME/opencode/opencode.json[c], ~/.config/opencode/opencode.json[c])
  const ocCandidates = [
    process.env.OPENCODE_CONFIG,
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'opencode', 'opencode.jsonc') : null,
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'opencode', 'opencode.json') : null,
    join(home, '.config', 'opencode', 'opencode.jsonc'),
    join(home, '.config', 'opencode', 'opencode.json'),
  ].filter(Boolean)
  let ocCfg = null
  for (const p of ocCandidates) {
    ocCfg = p.endsWith('.jsonc') ? safeReadJsonc(p) : (safeReadJson(p) || safeReadJsonc(p))
    if (ocCfg && typeof ocCfg === 'object') break
  }
  if (ocCfg && typeof ocCfg === 'object') {
    const seen = new Set()
    const pushOc = (m) => {
      if (typeof m === 'string' && m.trim() && !seen.has(m.trim())) {
        seen.add(m.trim())
        out.opencode.models.push(m.trim())
      }
    }
    if (typeof ocCfg.model === 'string') {
      out.opencode.defaultModel = ocCfg.model
      pushOc(ocCfg.model)
    }
    if (ocCfg.provider && typeof ocCfg.provider === 'object') {
      for (const [provId, prov] of Object.entries(ocCfg.provider)) {
        if (!prov || typeof prov !== 'object' || !prov.models || typeof prov.models !== 'object') continue
        for (const modelId of Object.keys(prov.models)) {
          pushOc(`${provId}/${modelId}`)
        }
      }
    }
  }

  return out
}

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

function mapClaudePermission(mode) {
  if (mode === 'read-only') return 'plan'
  if (mode === 'auto') return 'bypassPermissions'
  return 'acceptEdits'
}

function mapCodexSandbox(mode) {
  if (mode === 'read-only') return 'read-only'
  if (mode === 'auto') return 'danger-full-access'
  return 'workspace-write'
}

function mapGeminiApproval(mode) {
  if (mode === 'read-only') return 'default'
  if (mode === 'auto') return 'yolo'
  return 'auto_edit'
}

function extractProgressLine(backend, chunkText) {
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

/**
 * Spawn one CLI subprocess cleanly with bounded output, optional stdin prompt, progress callback, and timeout abort.
 */
function runSpawned({ command, args, cwd, env, stdinText, timeoutMs, signal, backend, onProgress }) {
  return new Promise((resolvePromise) => {
    let settled = false
    let timedOut = false
    const startedAt = Date.now()
    const stdoutChunks = []
    const stderrChunks = []
    let stdoutBytes = 0
    let stderrBytes = 0
    const MAX_BYTES = 8 * 1024 * 1024

    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })

    const finish = (outcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolvePromise({
        ...outcome,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      })
    }

    const terminate = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          }).unref?.()
        }
        child.kill('SIGTERM')
        setTimeout(() => {
          try { child.kill('SIGKILL') } catch {}
        }, 2500).unref?.()
      } catch {}
    }

    const onAbort = () => terminate()
    if (signal?.aborted) {
      terminate()
      finish({ exitCode: null, signal: 'ABORTED', error: 'aborted by caller' })
      return
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, Math.max(5000, timeoutMs || 300_000))
    timer.unref?.()

    child.stdout?.on('data', (chunk) => {
      if (stdoutBytes < MAX_BYTES) {
        stdoutChunks.push(chunk)
        stdoutBytes += chunk.length
      }
      if (typeof onProgress === 'function') {
        const line = extractProgressLine(backend || 'cli', chunk.toString('utf8'))
        if (line) onProgress({ text: line, elapsedMs: Date.now() - startedAt })
      }
    })
    child.stderr?.on('data', (chunk) => {
      if (stderrBytes < MAX_BYTES) {
        stderrChunks.push(chunk)
        stderrBytes += chunk.length
      }
    })
    child.on('error', (err) => {
      finish({ exitCode: null, signal: null, error: err.message })
    })
    child.on('close', (code, sig) => {
      finish({ exitCode: code, signal: sig, error: null })
    })

    if (stdinText !== undefined && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(stdinText, 'utf8')
    }
  })
}

/**
 * Execute or resume a local CLI agent task.
 * @param {{
 *   backend: 'claude'|'codex'|'gemini'|'opencode',
 *   prompt: string,
 *   cwd: string,
 *   model?: string,
 *   effort?: string,
 *   permissionMode?: 'read-only'|'workspace-write'|'auto',
 *   resumeSessionId?: string,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 * }} opts
 */
export async function executeCliAgent(opts) {
  const binPath = findOnPath(opts.backend)
  if (!binPath) {
    return {
      ok: false,
      backend: opts.backend,
      error: `CLI "${opts.backend}" not found on PATH`,
      text: '',
      sessionId: null,
      durationMs: 0,
    }
  }

  const startedAt = Date.now()
  const { rawArgs, env, stdinText, codexLastMsgFile } = buildCliInvocation(opts)
  const knownCliModels = discoverCliModels()
  const defaultModel = knownCliModels[opts.backend]?.defaultModel || null

  const { command, args } = resolveWindowsCmdShim(binPath, rawArgs)
  const proc = await runSpawned({
    command,
    args,
    cwd: opts.cwd,
    env,
    stdinText,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    backend: opts.backend,
    onProgress: opts.onProgress,
  })
  const durationMs = Date.now() - startedAt

  let codexLastMsg = null
  if (codexLastMsgFile) {
    try {
      if (existsSync(codexLastMsgFile)) codexLastMsg = readFileSync(codexLastMsgFile, 'utf8')
    } catch {}
    try { rmSync(codexLastMsgFile, { force: true }) } catch {}
  }

  let parsed
  if (opts.backend === 'claude') parsed = parseClaudeOutput(proc.stdout)
  else if (opts.backend === 'codex') parsed = parseCodexOutput(proc.stdout, codexLastMsg)
  else if (opts.backend === 'gemini') parsed = parseGeminiOutput(proc.stdout)
  else parsed = parseOpencodeOutput(proc.stdout)

  if (proc.timedOut) {
    return {
      ...parsed,
      ok: false,
      backend: opts.backend,
      durationMs,
      exitCode: proc.exitCode,
      error: `CLI "${opts.backend}" timed out after ${opts.timeoutMs || 300_000}ms`,
    }
  }
  if (proc.error) {
    return {
      ...parsed,
      ok: false,
      backend: opts.backend,
      durationMs,
      exitCode: proc.exitCode,
      error: proc.error,
    }
  }
  if (proc.exitCode !== 0 && !parsed.ok) {
    const stderrTail = proc.stderr.trim().split(/\r?\n/).slice(-8).join('\n')
    return {
      ...parsed,
      ok: false,
      backend: opts.backend,
      durationMs,
      exitCode: proc.exitCode,
      error: parsed.error || stderrTail || `exit code ${proc.exitCode}`,
    }
  }

  return {
    ...parsed,
    backend: opts.backend,
    requestedModel: opts.model || null,
    resolvedModel: parsed.resolvedModel || opts.model || defaultModel,
    durationMs,
    exitCode: proc.exitCode,
    stderrTail: proc.stderr.trim().split(/\r?\n/).slice(-5).join('\n'),
  }
}

/**
 * Build CLI argv, environment overrides, and stdin payload for one invocation.
 * Exported for deterministic unit verification.
 */
export function buildCliInvocation(opts) {
  const mode = opts.permissionMode || 'workspace-write'
  const env = { ...process.env }
  let rawArgs = []
  let stdinText = undefined
  let codexLastMsgFile = null

  if (opts.backend === 'claude') {
    rawArgs = ['-p', '--output-format', 'json', '--permission-mode', mapClaudePermission(mode), '--permission-prompts', 'none']
    if (opts.model) rawArgs.push('--model', opts.model)
    if (opts.effort) rawArgs.push('--effort', opts.effort)
    if (opts.resumeSessionId) rawArgs.push('--resume', opts.resumeSessionId)
    if (opts.prompt.length > 4000 || opts.prompt.startsWith('-') || /[\r\n]/.test(opts.prompt)) {
      stdinText = opts.prompt
    } else {
      rawArgs.push('--', opts.prompt)
    }
  } else if (opts.backend === 'codex') {
    codexLastMsgFile = join(tmpdir(), `dsh-router-codex-${randomUUID()}.txt`)
    let codexProvider = null
    let codexModel = opts.model || null
    if (codexModel && codexModel.includes('/')) {
      const slash = codexModel.indexOf('/')
      codexProvider = codexModel.slice(0, slash)
      codexModel = codexModel.slice(slash + 1)
    }
    const commonFlags = []
    if (codexProvider) commonFlags.push('-c', `model_provider=${JSON.stringify(codexProvider)}`)
    if (opts.effort) commonFlags.push('-c', `model_reasoning_effort=${JSON.stringify(opts.effort)}`)
    if (codexModel) commonFlags.push('-m', codexModel)

    if (opts.resumeSessionId) {
      rawArgs = ['exec', 'resume', '--json', '--skip-git-repo-check', '-o', codexLastMsgFile, ...commonFlags, opts.resumeSessionId, '-']
    } else {
      rawArgs = ['exec', '--json', '--skip-git-repo-check', '-C', opts.cwd, '-s', mapCodexSandbox(mode), '-o', codexLastMsgFile, ...commonFlags, '-']
    }
    stdinText = opts.prompt
  } else if (opts.backend === 'gemini') {
    env.GEMINI_CLI_NO_RELAUNCH = '1'
    rawArgs = ['--output-format', 'json', '--skip-trust', '--approval-mode', mapGeminiApproval(mode)]
    if (opts.model) rawArgs.push('-m', opts.model)
    if (opts.resumeSessionId) rawArgs.push('-r', opts.resumeSessionId)
    if (opts.prompt.length > 4000 || opts.prompt.startsWith('-') || /[\r\n]/.test(opts.prompt)) {
      rawArgs.push('-p', '')
      stdinText = opts.prompt
    } else {
      rawArgs.push('-p', opts.prompt)
    }
  } else if (opts.backend === 'opencode') {
    rawArgs = ['run', '--format', 'json', '--dir', opts.cwd]
    if (mode === 'read-only') rawArgs.push('--agent', 'plan')
    if (opts.model) rawArgs.push('-m', opts.model)
    if (opts.effort) rawArgs.push('--variant', opts.effort)
    if (mode === 'auto') rawArgs.push('--auto')
    if (opts.resumeSessionId) rawArgs.push('-s', opts.resumeSessionId)
    rawArgs.push('--', opts.prompt)
  }

  return { rawArgs, env, stdinText, codexLastMsgFile }
}
