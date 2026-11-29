/**
 * Shared helpers for local agent CLI discovery and invocation:
 * PATH lookup, Windows `.cmd` shim resolution, and tolerant config readers.
 * @module dsh-agent-router/lib/cli/shared
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'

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

export function safeReadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

export function stripJsonc(raw) {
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

export function safeReadText(filePath) {
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}
