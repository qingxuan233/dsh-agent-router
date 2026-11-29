/**
 * Build-time Typert RPC contract for dsh-agent-router.
 * Keep free of bare package imports so link-installed bundles load directly.
 * @module dsh-agent-router/typert
 */

const PACKAGE = 'dsh-agent-router'
const ARGS_SYMBOL = PACKAGE + '/typert#EndpointArgs'
const RESULT_SYMBOL = PACKAGE + '/typert#JsonResult'

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function assertMarshalable(value, seen) {
  const marker = seen || new Set()
  if (value === null || typeof value !== 'object') return value
  if (marker.has(value)) throw new TypeError('cyclic RPC result')
  marker.add(value)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) assertMarshalable(value[i], marker)
      return value
    }
    for (const key of Reflect.ownKeys(value)) assertMarshalable(value[key], marker)
    return value
  } finally {
    marker.delete(value)
  }
}

export function argsCodec() {
  return {
    mode: 'strict',
    typeSymbol: ARGS_SYMBOL,
    create: () => ({
      parse(value) {
        if (!isPlainObject(value)) throw new TypeError(PACKAGE + ': endpoint args must be a plain object')
        return value
      },
    }),
  }
}

export function resultCodec() {
  return {
    mode: 'strict',
    typeSymbol: RESULT_SYMBOL,
    create: () => ({ parse: (value) => assertMarshalable(value) }),
    encode: (value) => assertMarshalable(value),
  }
}

export function buildInvocation(packageName, endpoint) {
  return {
    id: packageName + '#' + packageName + '/' + endpoint,
    service: packageName,
    namespace: packageName,
    method: endpoint,
    invocation: { kind: 'direct' },
    parameters: [{ name: 'args', wire: 'args', source: 'json', codec: argsCodec() }],
    result: resultCodec(),
    sourceLocation: { file: 'lib/typert.host.js', line: 1, column: 1 },
  }
}

export const TYPERT = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  invocations: ['getState', 'saveConfig', 'resetConfig', 'clearCooldowns', 'testPlan', 'cancelRun', 'importLegacyConfig'].map((name) =>
    buildInvocation(PACKAGE, name),
  ),
  model: { services: [], events: [], objects: [] },
}

export default TYPERT
