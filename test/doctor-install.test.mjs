import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const script = join(root, 'scripts', 'doctor-install.mjs')

function runDoctor(args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' })
  const payload = result.stdout.trim().startsWith('{') ? JSON.parse(result.stdout) : null
  return { status: result.status, payload, stdout: result.stdout, stderr: result.stderr }
}

test('install doctor reports a healthy manifest for this package', () => {
  const { status, payload } = runDoctor(['--json'])
  assert.equal(status, 0)
  assert.equal(payload.ok, true)
  assert.equal(payload.errors, 0)
  assert.equal(payload.checks.find((check) => check.id === 'identity').status, 'ok')
  assert.equal(payload.checks.find((check) => check.id === 'files').status, 'ok')
})

test('install doctor fails with actionable errors for an incomplete package', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-doctor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'dsh-agent-router',
    version: '0.0.1',
    exports: { '.': './index.js' },
    files: ['index.js'],
  }), 'utf8')

  const { status, payload } = runDoctor(['--json', '--package', dir])
  assert.equal(status, 1)
  assert.equal(payload.ok, false)
  const failedIds = payload.checks.filter((check) => check.status === 'error').map((check) => check.id)
  assert.ok(failedIds.includes('exports:./client'), `expected missing client export, got ${failedIds.join(', ')}`)
  assert.ok(failedIds.includes('file:client.js'), `expected missing client.js, got ${failedIds.join(', ')}`)
  assert.ok(failedIds.includes('dsh:bundle'), `expected missing bundle patch, got ${failedIds.join(', ')}`)
})
