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
