/**
 * Safety guardrails shared by tool execution, ledger writes, and worktree ops:
 * secret redaction and path containment.
 * @module dsh-agent-router/lib/guardrails
 */

import { relative, resolve, sep } from 'node:path'

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',}]{6,}/gi,
]

/**
 * Redact known credential shapes from a single string.
 * @param {string} text
 */
export function redactText(text) {
  if (typeof text !== 'string' || !text) return text
  let out = text
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix) => `${prefix || ''}[redacted]`)
  }
  return out
}

/**
 * Recursively redact strings in plain objects/arrays.
 * @param {any} value
 */
export function redactSecrets(value) {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map(item => redactSecrets(item))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = redactSecrets(item)
    return out
  }
  return value
}

/**
 * Whether `target` resolves inside `root` (including `root` itself).
 * @param {string} root
 * @param {string} target
 */
export function isPathWithin(root, target) {
  if (!root || !target) return false
  const base = resolve(root)
  const resolved = resolve(target)
  const rel = relative(base, resolved)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('..'))
}

/**
 * Throw when a path escapes its allowed root.
 * @param {string} root
 * @param {string} target
 * @param {string} [label]
 */
export function assertPathWithin(root, target, label = 'path') {
  if (!isPathWithin(root, target)) {
    throw new Error(`${label} "${target}" is outside the allowed root "${root}"`)
  }
  return resolve(target)
}
