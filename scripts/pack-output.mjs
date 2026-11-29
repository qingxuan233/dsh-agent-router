/**
 * Parse the stdout of `npm pack --dry-run --json`.
 *
 * npm 11 and earlier print a JSON array with one entry per tarball.
 * npm 12 prints a JSON object keyed by package name. Both shapes carry the
 * same fields (`filename`, `size`, `files`), so callers can treat the result
 * as a flat list of entries.
 *
 * @param {string} raw stdout captured from `npm pack`
 * @returns {Array<object>} one entry per packed tarball
 */
export function parsePackOutput(raw) {
  const text = String(raw ?? '')
  const starts = [text.indexOf('['), text.indexOf('{')].filter(index => index >= 0)
  if (starts.length === 0) {
    throw new Error('npm pack did not print JSON')
  }
  const parsed = JSON.parse(text.slice(Math.min(...starts)))
  const entries = Array.isArray(parsed) ? parsed : Object.values(parsed)
  return entries.filter(entry => entry && typeof entry === 'object' && !Array.isArray(entry))
}
