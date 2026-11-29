import test from 'node:test'
import assert from 'node:assert/strict'

import { parsePackOutput } from '../scripts/pack-output.mjs'

const tarball = {
  id: 'dsh-agent-router@1.9.3',
  name: 'dsh-agent-router',
  version: '1.9.3',
  size: 176567,
  filename: 'dsh-agent-router-1.9.3.tgz',
  files: [{ path: 'index.js', size: 1200, mode: 420 }],
}

test('parses the npm 11 array shape', () => {
  const parsed = parsePackOutput(JSON.stringify([tarball]))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].filename, tarball.filename)
  assert.deepEqual(parsed[0].files, tarball.files)
})

test('parses the npm 12 object shape keyed by package name', () => {
  const parsed = parsePackOutput(JSON.stringify({ 'dsh-agent-router': tarball }))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].filename, tarball.filename)
  assert.deepEqual(parsed[0].files, tarball.files)
})

test('ignores log lines printed before the JSON payload', () => {
  const raw = `npm notice\n${JSON.stringify({ 'dsh-agent-router': tarball })}\n`
  const parsed = parsePackOutput(raw)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].filename, tarball.filename)
})

test('fails clearly when npm pack printed no JSON', () => {
  assert.throws(() => parsePackOutput('npm error code ENOENT'), /did not print JSON/)
})
