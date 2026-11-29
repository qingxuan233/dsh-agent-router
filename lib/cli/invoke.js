/**
 * Local CLI process invocation: argv construction, bounded spawning, and parsing
 * of the backend-specific output into a normalized result.
 * @module dsh-agent-router/lib/cli/invoke
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { discoverCliModels, cliBinaryName } from './discover.js'
import {
  extractProgressLine,
  mapClaudePermission,
  mapCodexSandbox,
  mapGeminiApproval,
  parseAntigravityOutput,
  parseClaudeOutput,
  parseCodexOutput,
  parseGeminiOutput,
  parseOpencodeOutput,
} from './parsers.js'
import { findOnPath, resolveWindowsCmdShim } from './shared.js'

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
 *   backend: 'claude'|'codex'|'gemini'|'opencode'|'antigravity',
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
  const binPath = findOnPath(cliBinaryName(opts.backend))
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
  else if (opts.backend === 'antigravity') parsed = parseAntigravityOutput(proc.stdout)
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
  const extra = Array.isArray(opts.sandboxArgs) ? opts.sandboxArgs : []
  let rawArgs = []
  let stdinText = undefined
  let codexLastMsgFile = null

  if (opts.backend === 'claude') {
    rawArgs = ['-p', '--output-format', 'json', '--permission-mode', mapClaudePermission(mode), '--permission-prompts', 'none']
    if (opts.model) rawArgs.push('--model', opts.model)
    if (opts.effort) rawArgs.push('--effort', opts.effort)
    if (opts.resumeSessionId) rawArgs.push('--resume', opts.resumeSessionId)
    rawArgs.push(...extra)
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
    commonFlags.push(...extra)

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
    rawArgs.push(...extra)
    if (opts.prompt.length > 4000 || opts.prompt.startsWith('-') || /[\r\n]/.test(opts.prompt)) {
      rawArgs.push('-p', '')
      stdinText = opts.prompt
    } else {
      rawArgs.push('-p', opts.prompt)
    }
  } else if (opts.backend === 'antigravity') {
    rawArgs = ['-p', opts.prompt, '--output-format', 'json']
    if (mode === 'read-only') rawArgs.push('--mode', 'plan')
    else if (mode === 'auto') rawArgs.push('--dangerously-skip-permissions')
    if (opts.model) rawArgs.push('--model', opts.model)
    if (opts.effort) rawArgs.push('--effort', opts.effort)
    if (opts.resumeSessionId) rawArgs.push('--conversation', opts.resumeSessionId)
    rawArgs.push(...extra)
  } else if (opts.backend === 'opencode') {
    rawArgs = ['run', '--format', 'json', '--dir', opts.cwd]
    if (mode === 'read-only') rawArgs.push('--agent', 'plan')
    if (opts.model) rawArgs.push('-m', opts.model)
    if (opts.effort) rawArgs.push('--variant', opts.effort)
    if (mode === 'auto') rawArgs.push('--auto')
    if (opts.resumeSessionId) rawArgs.push('-s', opts.resumeSessionId)
    rawArgs.push(...extra)
    rawArgs.push('--', opts.prompt)
  }

  return { rawArgs, env, stdinText, codexLastMsgFile }
}
