/**
 * Shared helpers for the Host router modules.
 * @module dsh-agent-router/lib/router/util
 */

export function describeThrown(value) {
  try {
    return value instanceof Error ? `${value.name}: ${value.message}` : String(value)
  } catch {
    return 'unrenderable error'
  }
}

/** Structured error for tool arguments rejected before any side effect. */
export class ToolArgumentError extends Error {
  constructor(toolName, issues) {
    super(`${toolName} invalid arguments: ${issues.map(issue => issue.message).join('; ')}`)
    this.name = 'ToolArgumentError'
    this.code = 'invalid_arguments'
    this.tool = toolName
    this.issues = issues
  }
}

/**
 * Validate top-level tool arguments against the registered JSON Schema subset
 * (required / type / enum / numeric bounds / item count). Kept intentionally
 * small so nested payloads stay governed by their own normalizers.
 */
export function validateToolArguments(toolName, schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new ToolArgumentError(toolName, [{ path: '', message: 'arguments must be an object' }])
  }
  const issues = []
  for (const key of schema.required || []) {
    const value = args[key]
    if (value === undefined || value === null || value === '') {
      issues.push({ path: key, message: `${key} is required` })
    }
  }
  for (const [key, rule] of Object.entries(schema.properties || {})) {
    const value = args[key]
    if (value === undefined || value === null) continue
    const fail = (expected) => issues.push({ path: key, message: `${key} must be ${expected}` })
    if (rule.type === 'string' && typeof value !== 'string') fail('a string')
    if (rule.type === 'boolean' && typeof value !== 'boolean') fail('a boolean')
    if (rule.type === 'integer' && !Number.isInteger(value)) fail('an integer')
    if (rule.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) fail('a finite number')
    if (rule.type === 'array' && !Array.isArray(value)) fail('an array')
    if (rule.enum && !rule.enum.includes(value)) fail(`one of ${rule.enum.join(', ')}`)
    if (typeof value === 'number') {
      if (rule.minimum !== undefined && value < rule.minimum) fail(`>= ${rule.minimum}`)
      if (rule.maximum !== undefined && value > rule.maximum) fail(`<= ${rule.maximum}`)
    }
    if (Array.isArray(value)) {
      if (rule.minItems !== undefined && value.length < rule.minItems) fail(`at least ${rule.minItems} items`)
      if (rule.maxItems !== undefined && value.length > rule.maxItems) fail(`at most ${rule.maxItems} items`)
    }
  }
  if (issues.length > 0) throw new ToolArgumentError(toolName, issues)
  return args
}

/**
 * Recursively normalize a return payload into lossless JSON:
 * omits `undefined` object properties, replaces `undefined` array slots
 * and non-finite numbers (`NaN`, `Infinity`, `-0`) with JSON-safe values.
 */
export function toLosslessJson(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (value === undefined || typeof value !== 'object') {
    return null
  }
  if (seen.has(value)) return null
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map(item => (item === undefined ? null : toLosslessJson(item, seen)))
    }
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      out[k] = toLosslessJson(v, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function callerCwd(agent) {
  return agent?.cwd || agent?.session?.header?.cwd || process.cwd()
}
