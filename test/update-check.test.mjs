import assert from 'node:assert/strict'
import test from 'node:test'

import { RPC_ENDPOINTS } from '../lib/rpc-contract.js'
import {
  checkForUpdate,
  compareVersions,
  parseVersion,
  resetUpdateCache,
} from '../lib/update-check.js'

const SOURCE = { owner: 'qingxuan233', repo: 'dsh-agent-router', branch: 'main' }
const INSTALLED = {
  name: 'dsh-agent-router',
  version: '1.6.0',
  repository: { url: 'git+https://github.com/qingxuan233/dsh-agent-router.git' },
}

function jsonResponse(version) {
  const text = JSON.stringify({ name: 'dsh-agent-router', version })
  return {
    ok: true,
    status: 200,
    json: async () => ({ encoding: 'base64', content: Buffer.from(text).toString('base64') }),
  }
}

test('compareVersions handles releases, prereleases, and invalid input', () => {
  assert.equal(compareVersions('1.6.1', '1.6.0'), 1)
  assert.equal(compareVersions('1.6.0', '1.6.0'), 0)
  assert.equal(compareVersions('1.5.9', '1.6.0'), -1)
  assert.equal(compareVersions('1.6.0-beta.2', '1.6.0-beta.1'), 1)
  assert.equal(compareVersions('1.6.0', '1.6.0-beta.1'), 1)
  assert.equal(compareVersions('not-a-version', '1.6.0'), 0)
  assert.deepEqual(parseVersion('v2.0.0-rc.1+build.5'), {
    major: 2,
    minor: 0,
    patch: 0,
    prerelease: ['rc', '1'],
  })
})

test('checkForUpdate reports a newer GitHub version with an executable command', async () => {
  resetUpdateCache()
  let requested = ''
  const res = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    now: () => 1_000,
    fetchImpl: async (url) => {
      requested = String(url)
      return jsonResponse('1.6.1')
    },
  })
  assert.match(requested, /^https:\/\/api\.github\.com\/repos\/qingxuan233\/dsh-agent-router\/contents\/package\.json/)
  assert.equal(res.ok, true)
  assert.equal(res.currentVersion, '1.6.0')
  assert.equal(res.latestVersion, '1.6.1')
  assert.equal(res.hasUpdate, true)
  assert.equal(res.ahead, false)
  assert.equal(res.updateCommand, 'pnpm add "dsh-agent-router@github:qingxuan233/dsh-agent-router#main"')
  assert.match(res.releasesUrl, /github\.com\/qingxuan233\/dsh-agent-router/)
})

test('checkForUpdate treats equal and older remote versions as up to date', async () => {
  for (const latest of ['1.6.0', '1.5.0']) {
    resetUpdateCache()
    const res = await checkForUpdate({
      installed: INSTALLED,
      source: SOURCE,
      now: () => 2_000,
      fetchImpl: async () => jsonResponse(latest),
    })
    assert.equal(res.ok, true)
    assert.equal(res.hasUpdate, false)
    assert.equal(res.ahead, latest === '1.5.0')
  }
})

test('network failures resolve safely and are cached until forced', async () => {
  resetUpdateCache()
  let calls = 0
  const failing = async () => {
    calls += 1
    throw new Error('offline')
  }

  const first = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    now: () => 10_000,
    fetchImpl: failing,
  })
  assert.equal(first.ok, false)
  assert.match(first.error, /offline/)

  const cached = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    now: () => 11_000,
    fetchImpl: async () => jsonResponse('1.6.1'),
  })
  assert.equal(cached.ok, false)
  assert.equal(calls, 1, 'cached failure must not hit the network again')

  const forced = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    force: true,
    now: () => 12_000,
    fetchImpl: async () => jsonResponse('1.6.1'),
  })
  assert.equal(forced.ok, true)
  assert.equal(forced.hasUpdate, true)
})

test('HTTP errors and malformed versions are reported, not thrown', async () => {
  resetUpdateCache()
  const httpError = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    now: () => 20_000,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  })
  assert.equal(httpError.ok, false)
  assert.match(httpError.error, /HTTP 503/)

  resetUpdateCache()
  const badVersion = await checkForUpdate({
    installed: INSTALLED,
    source: SOURCE,
    now: () => 21_000,
    fetchImpl: async () => jsonResponse('latest'),
  })
  assert.equal(badVersion.ok, false)
  assert.match(badVersion.error, /invalid remote version/)
})

test('checkUpdate is part of the shared RPC contract', () => {
  assert.ok(RPC_ENDPOINTS.includes('checkUpdate'))
})
