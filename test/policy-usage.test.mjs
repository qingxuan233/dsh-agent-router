import assert from 'node:assert/strict'
import test from 'node:test'

import { buildCliInvocation } from '../lib/cli-runners.js'
import { validateRouterConfig } from '../lib/config-schema.js'
import { buildBaseConfig } from '../lib/config-normalize.js'
import { normalizeCliSandboxArgs } from '../lib/config-limits.js'
import { applyEcosystemPolicies } from '../lib/router/policy.js'
import { summarizeUsage, usageToCsv } from '../lib/router/usage.js'
import { describeTierToolPolicy, normalizeToolPolicy } from '../lib/tool-policies.js'

const candidates = () => ([
  { kind: 'dsh', key: 'dsh:a' },
  { kind: 'cli', key: 'cli:claude', backend: 'claude' },
  { kind: 'dsh', key: 'dsh:b' },
])

test('round-robin rotates DSH candidates without moving explicit CLI slots', () => {
  const out = applyEcosystemPolicies(candidates(), {
    tier: 'T2',
    cfg: { rankingStrategy: 'round-robin' },
    routeMetrics: {},
    rotationOffset: 1,
  })
  assert.deepEqual(out.candidates.map(c => c.key), ['dsh:b', 'cli:claude', 'dsh:a'])
  assert.ok(out.notes.some(note => note.includes('round-robin')))
})

test('usage-lowest orders DSH by total historical usage', () => {
  const out = applyEcosystemPolicies(candidates(), {
    tier: 'T2',
    cfg: { rankingStrategy: 'usage-lowest' },
    routeMetrics: {
      'dsh:a': { successCount: 4, failCount: 2 },
      'dsh:b': { successCount: 1, failCount: 0 },
    },
  })
  assert.deepEqual(out.candidates.map(c => c.key), ['dsh:b', 'cli:claude', 'dsh:a'])
})

test('healthy strategy keeps the adaptive EWMA behaviour', () => {
  const out = applyEcosystemPolicies(candidates(), {
    tier: 'T2',
    cfg: { rankingStrategy: 'healthy', adaptiveRanking: true },
    routeMetrics: {
      'dsh:a': { recentOutcomes: [false, false, false], successCount: 0, failCount: 3 },
      'dsh:b': { recentOutcomes: [true, true, true, true], successCount: 4, failCount: 0 },
    },
  })
  assert.deepEqual(out.candidates.map(c => c.key), ['dsh:b', 'cli:claude', 'dsh:a'])
})

test('usage summary counts only router runs and renders CSV with totals', () => {
  const summary = summarizeUsage([
    { tier: 'T1', status: 'completed', durationMs: 1000, costUsd: 0.25, usage: { input_tokens: 100, output_tokens: 20 } },
    { tier: 'T1', status: 'failed', durationMs: 500, usage: { inputTokens: 50 } },
    { tier: 'T2', status: 'dispatched' },
    { status: 'completed' },
  ])
  const t1 = summary.rows.find(row => row.tier === 'T1')
  assert.equal(t1.runs, 2)
  assert.equal(t1.completed, 1)
  assert.equal(t1.failed, 1)
  assert.equal(t1.inputTokens, 150)
  assert.equal(t1.outputTokens, 20)
  assert.equal(t1.costUsd, 0.25)
  assert.equal(summary.rows.find(row => row.tier === 'T2').running, 1)
  assert.equal(summary.rows.find(row => row.tier === 'unknown').completed, 1)
  assert.equal(summary.totals.runs, 4)

  const lines = usageToCsv(summary).split('\n')
  assert.equal(lines[0], 'tier,runs,completed,failed,cancelled,running,escalated,duration_ms,cost_usd,input_tokens,output_tokens,cached_tokens,reasoning_tokens')
  assert.ok(lines[lines.length - 1].startsWith('total,4,'), lines[lines.length - 1])
})

test('tool policies normalize safely and report host enforcement', () => {
  assert.deepEqual(
    normalizeToolPolicy({ allow: ['read', ' read ', 'grep'], deny: ['bash'], __proto__: { allow: ['x'] } }),
    { allow: ['read', 'grep'], deny: ['bash'] },
  )
  assert.equal(normalizeToolPolicy({ allow: [1, '', 'bad name!'] }), undefined)
  assert.equal(normalizeToolPolicy(null), undefined)

  const declared = describeTierToolPolicy({}, { toolPolicies: { deny: ['bash'] } })
  assert.equal(declared.declared, true)
  assert.equal(declared.enforced, false)
  assert.ok(declared.reason.includes('Agent Preset'))

  const undeclared = describeTierToolPolicy({}, {})
  assert.deepEqual(undeclared, { declared: false, enforced: false })
})

test('per-platform CLI sandbox args are bounded and only reach the named backend', () => {
  const raw = normalizeCliSandboxArgs({
    codex: { win32: ['--sandbox', 'workspace-write', ' '], linux: ['x'] },
    claude: { plan9: ['nope'] },
    __proto__: { win32: ['evil'] },
  })
  assert.deepEqual(raw, { codex: { win32: ['--sandbox', 'workspace-write'], linux: ['x'] } })

  const claude = buildCliInvocation({
    backend: 'claude',
    prompt: 'hello',
    cwd: 'C:/tmp',
    sandboxArgs: ['--sandbox', 'strict'],
  })
  assert.deepEqual(claude.rawArgs.slice(0, 2), ['-p', '--output-format'])
  assert.ok(claude.rawArgs.includes('--sandbox'))

  const codex = buildCliInvocation({ backend: 'codex', prompt: 'hello', cwd: 'C:/tmp', sandboxArgs: ['--extra'] })
  assert.ok(codex.rawArgs.includes('--extra'))

  const gemini = buildCliInvocation({ backend: 'gemini', prompt: 'hello', cwd: 'C:/tmp', sandboxArgs: ['--extra'] })
  assert.ok(gemini.rawArgs.includes('--extra'))

  const opencode = buildCliInvocation({ backend: 'opencode', prompt: 'hello', cwd: 'C:/tmp', sandboxArgs: ['--extra'] })
  assert.ok(opencode.rawArgs.indexOf('--extra') < opencode.rawArgs.indexOf('--'))

  const plain = buildCliInvocation({ backend: 'claude', prompt: 'hello', cwd: 'C:/tmp' })
  assert.ok(!plain.rawArgs.includes('--extra'))
})

test('config schema validates ranking strategy, sandbox args, and tier tool policies', () => {
  const ok = validateRouterConfig({
    rankingStrategy: 'round-robin',
    cliSandboxArgs: { codex: { win32: ['--sandbox', 'workspace-write'] } },
    tiers: { T4: { toolPolicies: { deny: ['bash'] }, dsh: [], cli: [] } },
  })
  assert.equal(ok.issues, undefined)
  assert.equal(ok.value.rankingStrategy.get(), 'round-robin')
  assert.deepEqual(ok.value.cliSandboxArgs.get(), { codex: { win32: ['--sandbox', 'workspace-write'] } })

  assert.ok(validateRouterConfig({ rankingStrategy: 'fastest' }).issues?.length > 0)
  assert.ok(validateRouterConfig({ cliSandboxArgs: 'nope' }).issues?.length > 0)
  assert.ok(validateRouterConfig({ tiers: { T1: { toolPolicies: { allow: 'read' }, dsh: [], cli: [] } } }).issues?.length > 0)

  const base = buildBaseConfig({ rankingStrategy: 'usage-lowest', cliSandboxArgs: { claude: { linux: ['--x'] } } })
  assert.equal(base.rankingStrategy, 'usage-lowest')
  assert.deepEqual(base.cliSandboxArgs, { claude: { linux: ['--x'] } })
})
