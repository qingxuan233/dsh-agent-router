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
import { tmpdir } from 'node:os'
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
    return {
      ok: !isErr && Boolean(text.trim()),
      text,
      sessionId: item.session_id || item.sessionId || null,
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
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const ev = JSON.parse(line)
      if (ev.type === 'thread.started' && ev.thread_id) {
        sessionId = ev.thread_id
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
    return {
      ok: Boolean(text.trim()),
      text,
      sessionId: parsed.session_id || null,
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
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const ev = JSON.parse(line)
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
  const text = chunks.join('') || stdout.trim()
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

/**
 * Spawn one CLI subprocess cleanly with bounded output, optional stdin prompt, and timeout abort.
 */
function runSpawned({ command, args, cwd, env, stdinText, timeoutMs, signal }) {
  return new Promise((resolvePromise) => {
    let settled = false
    let timedOut = false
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
  const mode = opts.permissionMode || 'workspace-write'
  const env = { ...process.env }
  let rawArgs = []
  let stdinText = undefined
  let codexLastMsgFile = null

  if (opts.backend === 'claude') {
    rawArgs = ['-p', '--output-format', 'json', '--permission-mode', mapClaudePermission(mode)]
    if (opts.model) rawArgs.push('--model', opts.model)
    if (opts.effort) rawArgs.push('--effort', opts.effort)
    if (opts.resumeSessionId) rawArgs.push('--resume', opts.resumeSessionId)
    if (opts.prompt.length > 6000) {
      stdinText = opts.prompt
    } else {
      rawArgs.push(opts.prompt)
    }
  } else if (opts.backend === 'codex') {
    codexLastMsgFile = join(tmpdir(), `dsh-router-codex-${randomUUID()}.txt`)
    if (opts.resumeSessionId) {
      rawArgs = ['exec', 'resume', '--json', '--skip-git-repo-check', '-o', codexLastMsgFile]
      if (opts.model) rawArgs.push('-m', opts.model)
      rawArgs.push(opts.resumeSessionId, '-')
    } else {
      rawArgs = ['exec', '--json', '--skip-git-repo-check', '-C', opts.cwd, '-s', mapCodexSandbox(mode), '-o', codexLastMsgFile]
      if (opts.model) rawArgs.push('-m', opts.model)
      rawArgs.push('-')
    }
    stdinText = opts.prompt
  } else if (opts.backend === 'gemini') {
    env.GEMINI_CLI_NO_RELAUNCH = '1'
    rawArgs = ['--output-format', 'json', '--approval-mode', mapGeminiApproval(mode)]
    if (opts.model) rawArgs.push('-m', opts.model)
    if (opts.resumeSessionId) rawArgs.push('-r', opts.resumeSessionId)
    if (opts.prompt.length > 6000) {
      rawArgs.push('-p', '')
      stdinText = opts.prompt
    } else {
      rawArgs.push('-p', opts.prompt)
    }
  } else if (opts.backend === 'opencode') {
    rawArgs = ['run', '--format', 'json', '--dir', opts.cwd]
    if (opts.model) rawArgs.push('-m', opts.model)
    if (opts.effort) rawArgs.push('--variant', opts.effort)
    if (mode === 'auto') rawArgs.push('--auto')
    if (opts.resumeSessionId) rawArgs.push('-s', opts.resumeSessionId)
    rawArgs.push(opts.prompt)
  }

  const { command, args } = resolveWindowsCmdShim(binPath, rawArgs)
  const proc = await runSpawned({
    command,
    args,
    cwd: opts.cwd,
    env,
    stdinText,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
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
    durationMs,
    exitCode: proc.exitCode,
    stderrTail: proc.stderr.trim().split(/\r?\n/).slice(-5).join('\n'),
  }
}
