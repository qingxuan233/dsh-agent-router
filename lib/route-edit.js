/**
 * Pure route-editing helpers shared by the browser UI and unit tests.
 *
 * Keeping normalization, duplicate detection, and list movement outside the
 * React component makes the "add DSH model route" flow easier to maintain and
 * lets drag-and-drop reordering be tested without a DOM.
 * @module dsh-agent-router/lib/route-edit
 */

/** Empty DSH route draft used by the add form. */
export const EMPTY_DSH_ROUTE_INPUT = Object.freeze({
  provider: '',
  model: '',
  reasoningEffort: '',
  note: '',
})

/**
 * Normalize a raw add-form value into a route entry.
 * Returns null when provider or model is empty after trimming.
 * @param {{ provider?: string, model?: string, reasoningEffort?: string, note?: string }} input
 */
export function normalizeDshRouteInput(input) {
  const provider = String(input?.provider ?? '').trim()
  const model = String(input?.model ?? '').trim()
  if (!provider || !model) return null
  const reasoningEffort = String(input?.reasoningEffort ?? '').trim()
  const note = String(input?.note ?? '').trim()
  return {
    provider,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(note ? { note } : {}),
  }
}

/**
 * Whether the same provider/model/effort route already exists in a tier chain.
 * @param {Array<Record<string, any>>} list
 * @param {{ provider: string, model: string, reasoningEffort?: string }} route
 */
export function hasDshRoute(list, route) {
  if (!Array.isArray(list) || !route) return false
  return list.some(item => item
    && item.provider === route.provider
    && item.model === route.model
    && (item.reasoningEffort || '') === (route.reasoningEffort || ''))
}

/**
 * Append a normalized route unless an identical entry already exists.
 * @param {Array<Record<string, any>>} list
 * @param {{ provider: string, model: string, reasoningEffort?: string, note?: string } | null} route
 * @returns {{ list: Array<Record<string, any>>, added: boolean }}
 */
export function appendDshRoute(list, route) {
  const current = Array.isArray(list) ? list : []
  if (!route || hasDshRoute(current, route)) {
    return { list: current, added: false }
  }
  return { list: [...current, route], added: true }
}

/**
 * Move an item inside a list, clamping the target index. Returns a new array.
 * @param {Array<any>} list
 * @param {number} from
 * @param {number} to
 */
export function moveListItem(list, from, to) {
  if (!Array.isArray(list)) return []
  const source = Number(from)
  const target = Number(to)
  if (!Number.isInteger(source) || !Number.isInteger(target)) return list.slice()
  if (source < 0 || source >= list.length) return list.slice()
  const clamped = Math.max(0, Math.min(list.length - 1, target))
  if (source === clamped) return list.slice()
  const copy = list.slice()
  const [item] = copy.splice(source, 1)
  copy.splice(clamped, 0, item)
  return copy
}
