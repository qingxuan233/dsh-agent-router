import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { apply } from '../index.js'
import { buildLegacyDoctorReport } from '../lib/diagnose-fallback.js'
import { RPC_ENDPOINTS, contractVersion } from '../lib/rpc-contract.js'
import { renderClient } from '../scripts/build-client.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

test('committed client.js matches the source build and inlines the contract handshake', () => {
  const committed = readFileSync(join(root, 'client.js'), 'utf8').replace(/\r\n/g, '\n')
  const rendered = renderClient().replace(/\r\n/g, '\n')
  assert.equal(committed, rendered, 'client.js is out of date; run `npm run build:client`')
  assert.ok(committed.includes('function contractVersion('), 'client must inline contractVersion')
  assert.ok(committed.includes('contractVersion()'), 'client must compute the expected contract version')
  for (const endpoint of RPC_ENDPOINTS) {
    assert.ok(committed.includes(`'${endpoint}'`), `client must inline RPC endpoint ${endpoint}`)
  }
})

test('Host getState exposes the contract and legacy snapshots degrade diagnostics safely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-e2e-'))
  try {
    const provided = new Map()
    const registered = new Map()
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'fixture-provider' }],
        listModels: async () => [{ id: 'fixture-model' }],
      } : undefined,
      provide(key, value) { provided.set(key, value) },
      tools: { register(def) { registered.set(def.name, def) }, get(name) { return registered.get(name) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(ctx, { ledgerFile: join(dir, 'state.json') })

    const rpc = provided.get('dsh-agent-router')
    const state = await rpc.getState()
    assert.equal(state.contract.version, contractVersion())
    assert.deepEqual(state.contract.endpoints, [...RPC_ENDPOINTS])

    // A legacy Host would omit `contract` entirely; the UI must still render a report.
    const legacy = await rpc.getState()
    delete legacy.contract
    const report = buildLegacyDoctorReport(legacy)
    assert.equal(report.degraded, true)
    assert.equal(report.checks.find(check => check.id === 'host-rpc').status, 'warn')
    assert.ok(report.suggestions.some(hint => hint.includes('relaunch DSH')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
