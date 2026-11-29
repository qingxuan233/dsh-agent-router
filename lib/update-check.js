/**
 * Read-only update checker for GitHub-hosted installs.
 *
 * The checker compares the installed package version with `package.json` on
 * the configured GitHub branch. Network failures, timeouts, and malformed
 * responses are reported as data instead of thrown errors so that routing and
 * the rest of the plugin keep working while offline.
 *
 * @module dsh-agent-router/lib/update-check
 */

import { readFileSync } from 'node:fs'

const PACKAGE = 'dsh-agent-router'
const PACKAGE_JSON = new URL('../package.json', import.meta.url)
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000
const FAILURE_TTL_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 8_000

const DEFAULT_SOURCE = Object.freeze({
  owner: 'qingxuan233',
  repo: 'dsh-agent-router',
  branch: 'main',
})

let installedPackage = null
let cache = null

/**
 * Clear the in-memory result cache. Intended for tests and manual refreshes.
 */
export function resetUpdateCache() {
  cache = null
}

/**
 * Parse a semver string (with optional prerelease/build metadata).
 * @param {unknown} value
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] } | null}
 */
export function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function compareIdentifiers(a, b) {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b))
  if (aNumeric) return -1
  if (bNumeric) return 1
  if (a === b) return 0
  return a < b ? -1 : 1
}

/**
 * Compare two semver strings.
 * @param {unknown} left
 * @param {unknown} right
 * @returns {-1 | 0 | 1} `0` when either value is not a valid version.
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return Math.sign(a[key] - b[key])
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const compared = compareIdentifiers(leftPart, rightPart)
    if (compared !== 0) return compared
  }
  return 0
}

/**
 * Resolve GitHub owner/repo from the package repository field.
 * @param {any} [pkg]
 * @returns {{ owner: string, repo: string, branch: string }}
 */
export function resolveGitHubSource(pkg = readInstalledPackage()) {
  const repository = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url
  const match = /github\.com[/:]([^/]+)\/([^/#]+)/.exec(String(repository || ''))
  return {
    owner: match?.[1] || DEFAULT_SOURCE.owner,
    repo: (match?.[2] || DEFAULT_SOURCE.repo).replace(/\.git$/, ''),
    branch: DEFAULT_SOURCE.branch,
  }
}

function readInstalledPackage() {
  if (installedPackage) return installedPackage
  try {
    installedPackage = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'))
  } catch {
    installedPackage = { name: PACKAGE, version: '0.0.0', repository: {} }
  }
  return installedPackage
}

async function fetchLatestVersion(source, options) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable')
  // Use the GitHub contents API instead of raw.githubusercontent.com: the raw
  // host is blocked or reset on some networks while api.github.com stays reachable.
  const url = 'https://api.github.com/repos/'
    + encodeURIComponent(source.owner) + '/'
    + encodeURIComponent(source.repo) + '/contents/package.json?ref='
    + encodeURIComponent(source.branch) + '&ts=' + Date.now()
  const response = await fetchImpl(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'dsh-agent-router-update-check',
      'x-github-api-version': '2022-11-28',
      'cache-control': 'no-cache',
    },
    signal: AbortSignal.timeout(options.timeoutMs || FETCH_TIMEOUT_MS),
  })
  if (!response || !response.ok) throw new Error('HTTP ' + (response?.status ?? 'error'))
  const payload = await response.json()
  if (!payload || typeof payload.content !== 'string') {
    throw new Error('GitHub API response has no package.json content')
  }
  const text = payload.encoding === 'base64'
    ? Buffer.from(payload.content, 'base64').toString('utf8')
    : payload.content
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('remote package.json is not valid JSON')
  }
  if (!data || typeof data.version !== 'string') throw new Error('remote package.json has no version')
  return data
}

/**
 * Check whether a newer version exists on the GitHub branch.
 *
 * @param {{
 *   force?: boolean,
 *   now?: () => number,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   installed?: any,
 *   source?: { owner: string, repo: string, branch: string },
 * }} [options]
 * @returns {Promise<Record<string, any>>} Always resolves; failures carry `ok: false`.
 */
export async function checkForUpdate(options = {}) {
  const now = typeof options.now === 'function' ? options.now() : Date.now()
  if (!options.force && cache && now - cache.checkedAt < cache.ttlMs) return cache.result

  const installed = options.installed || readInstalledPackage()
  const source = options.source || resolveGitHubSource(installed)
  const currentVersion = String(installed.version || '0.0.0')
  const checkedAt = new Date(now).toISOString()
  const repository = 'https://github.com/' + source.owner + '/' + source.repo
  const base = {
    currentVersion,
    checkedAt,
    source: { owner: source.owner, repo: source.repo, branch: source.branch },
    repository,
    releasesUrl: repository + '/commits/' + source.branch,
  }

  try {
    const latest = await fetchLatestVersion(source, options)
    if (!parseVersion(latest.version)) throw new Error('invalid remote version: ' + latest.version)
    const comparison = compareVersions(latest.version, currentVersion)
    const result = {
      ok: true,
      ...base,
      latestVersion: latest.version,
      hasUpdate: comparison > 0,
      ahead: comparison < 0,
      updateCommand: 'pnpm add "dsh-agent-router@github:' + source.owner + '/' + source.repo + '#' + source.branch + '"',
      npmCommand: 'pnpm add dsh-agent-router@latest',
    }
    cache = { checkedAt: now, ttlMs: SUCCESS_TTL_MS, result }
    return result
  } catch (error) {
    const result = {
      ok: false,
      ...base,
      error: error instanceof Error ? error.message : String(error),
    }
    cache = { checkedAt: now, ttlMs: FAILURE_TTL_MS, result }
    return result
  }
}
