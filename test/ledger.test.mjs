import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { RouterStore } from '../lib/ledger.js'

function makeDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agent-router-ledger-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeLogger() {
  const warnings = []
  return { warnings, logger: { warn: (message) => warnings.push(message) } }
}

test('missing ledger loads silently with empty state', (t) => {
  const dir = makeDir(t)
  const { warnings, logger } = makeLogger()
  const store = new RouterStore({ filePath: join(dir, 'state.json'), logger })
  assert.deepEqual(store.state.runs, [])
  assert.deepEqual(store.state.cooldowns, {})
  assert.deepEqual(warnings, [])
})

test('valid ledger loads persisted runs and cooldowns', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  writeFileSync(filePath, JSON.stringify({
    version: 1,
    cooldowns: { 'dsh:deepseek/chat': { failures: 1, until: Date.now() + 60_000 } },
    runs: [{ runId: 'rt-1', status: 'dispatched' }],
    routeMetrics: { 'dsh:deepseek/chat': { wins: 2, attempts: 3 } },
  }), 'utf8')
  const store = new RouterStore({ filePath })
  assert.equal(store.state.runs.length, 1)
  assert.equal(store.state.runs[0].runId, 'rt-1')
  assert.ok(store.state.cooldowns['dsh:deepseek/chat'])
  assert.equal(store.state.routeMetrics['dsh:deepseek/chat'].wins, 2)
  assert.ok(!readdirSync(dir).some((name) => name.includes('.corrupt-')), 'valid ledger must not be quarantined')
})

test('corrupt ledger is quarantined and state starts empty', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  writeFileSync(filePath, '{ this is not json', 'utf8')
  const { warnings, logger } = makeLogger()

  const store = new RouterStore({ filePath, logger })

  assert.deepEqual(store.state.runs, [])
  assert.deepEqual(store.state.cooldowns, {})
  assert.ok(!existsSync(filePath), 'corrupt ledger should be moved aside')
  const quarantined = readdirSync(dir).filter((name) => name.startsWith('state.json.corrupt-'))
  assert.equal(quarantined.length, 1, 'exactly one quarantine file is expected')
  assert.equal(readFileSync(join(dir, quarantined[0]), 'utf8'), '{ this is not json')
  assert.ok(warnings.some((line) => line.includes('quarantined corrupt ledger')), 'quarantine should be logged')
})

test('non-object ledger payload is quarantined', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  writeFileSync(filePath, '[1, 2, 3]', 'utf8')
  const { warnings, logger } = makeLogger()

  const store = new RouterStore({ filePath, logger })

  assert.deepEqual(store.state.runs, [])
  assert.ok(readdirSync(dir).some((name) => name.startsWith('state.json.corrupt-')))
  assert.ok(warnings.some((line) => line.includes('quarantined corrupt ledger')))
})

test('fenced upserts ignore late results from a superseded attempt', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  const store = new RouterStore({ filePath })
  store.upsertRun({ runId: 'rt-lease', status: 'queued', attemptId: 'attempt-a' })

  const applied = store.upsertRunIfCurrent({ runId: 'rt-lease', status: 'completed', summary: 'new' }, 'attempt-a')
  assert.equal(applied.applied, true)
  assert.equal(store.findRun('rt-lease').status, 'completed')

  const stale = store.upsertRunIfCurrent({ runId: 'rt-lease', status: 'failed', error: 'late' }, 'attempt-b')
  assert.equal(stale.applied, false)
  assert.equal(stale.stale, true)
  assert.equal(store.findRun('rt-lease').status, 'completed')
  assert.equal(store.findRun('rt-lease').error, undefined)
})

test('rotateAttempt invalidates in-flight updates from the previous lease', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  const store = new RouterStore({ filePath })
  store.upsertRun({ runId: 'rt-rotate', status: 'queued', attemptId: 'attempt-old' })

  const next = store.rotateAttempt('rt-rotate')
  assert.ok(next && next !== 'attempt-old')

  const late = store.upsertRunIfCurrent({ runId: 'rt-rotate', status: 'completed' }, 'attempt-old')
  assert.equal(late.stale, true)
  assert.equal(store.findRun('rt-rotate').status, 'queued')

  const owned = store.upsertRunIfCurrent({ runId: 'rt-rotate', status: 'completed' }, next)
  assert.equal(owned.applied, true)
  assert.equal(store.findRun('rt-rotate').status, 'completed')
  assert.equal(store.rotateAttempt('missing-run'), undefined)
})

test('save writes atomically and leaves no temp files behind', (t) => {
  const dir = makeDir(t)
  const filePath = join(dir, 'state.json')
  const store = new RouterStore({ filePath })
  store.upsertRun({ runId: 'rt-save', status: 'queued' })

  const names = readdirSync(dir)
  assert.ok(names.includes('state.json'))
  assert.ok(!names.some((name) => name.endsWith('.tmp')), `unexpected temp files: ${names.join(', ')}`)

  const reloaded = new RouterStore({ filePath })
  assert.equal(reloaded.state.runs[0].runId, 'rt-save')
})
