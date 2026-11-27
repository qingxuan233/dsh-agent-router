import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { classifyTask, mergeTierPolicies, nextEscalationTier } from '../lib/classifier.js'
import {
  parseClaudeOutput,
  parseCodexOutput,
  parseGeminiOutput,
  parseOpencodeOutput,
  resolveWindowsCmdShim,
} from '../lib/cli-runners.js'
import { RouterStore, routeKey } from '../lib/ledger.js'

test('classifyTask assigns T1-T4 accurately from task text and respects explicit overrides', () => {
  const t1 = classifyTask({ task: 'Search and summarize all markdown files in docs/' })
  assert.equal(t1.tier, 'T1')
  assert.equal(t1.domain, 'research')

  const t2 = classifyTask({ task: 'Implement a unit test suite for the CSV parser module' })
  assert.equal(t2.tier, 'T2')
  assert.equal(t2.domain, 'code')

  const t3 = classifyTask({ task: 'Refactor the cross-module concurrency architecture and fix the race condition deadlock' })
  assert.equal(t3.tier, 'T3')

  const t4 = classifyTask({ task: 'Review the git diff for security vulnerabilities and edge cases' })
  assert.equal(t4.tier, 'T4')
  assert.equal(t4.domain, 'review')

  const forced = classifyTask({ task: 'List files', tier: 'T3' })
  assert.equal(forced.tier, 'T3')
  assert.equal(forced.source, 'explicit')

  assert.equal(nextEscalationTier('T1'), 'T2')
  assert.equal(nextEscalationTier('T2'), 'T3')
  assert.equal(nextEscalationTier('T3'), null)
  assert.equal(nextEscalationTier('T4'), null)
})

test('mergeTierPolicies merges custom tier overrides without erasing sibling tiers', () => {
  const merged = mergeTierPolicies({
    T1: {
      preferBackend: 'cli',
      cli: [{ backend: 'gemini', model: 'flash' }],
    },
  })
  assert.equal(merged.T1.preferBackend, 'cli')
  assert.equal(merged.T1.cli[0].backend, 'gemini')
  assert.ok(merged.T2.dsh.length > 0)
  assert.ok(merged.T3.cli.length > 0)
})

test('CLI output parsers extract text, sessionId, cost, and errors', () => {
  const claude = parseClaudeOutput(JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Fixed the bug.',
    session_id: 'claude-sess-123',
    total_cost_usd: 0.042,
    usage: { input_tokens: 100, output_tokens: 50 },
  }))
  assert.equal(claude.ok, true)
  assert.equal(claude.sessionId, 'claude-sess-123')
  assert.equal(claude.text, 'Fixed the bug.')
  assert.equal(claude.costUsd, 0.042)

  const codex = parseCodexOutput([
    'WARNING: noisy startup banner',
    JSON.stringify({ type: 'thread.started', thread_id: 'thread-abc' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Codex done.' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 8 } }),
  ].join('\n'))
  assert.equal(codex.ok, true)
  assert.equal(codex.sessionId, 'thread-abc')
  assert.equal(codex.text, 'Codex done.')

  const gemini = parseGeminiOutput('Loaded cached credentials.\n' + JSON.stringify({
    session_id: 'gem-999',
    response: 'Gemini response text',
    stats: { models: {} },
  }))
  assert.equal(gemini.ok, true)
  assert.equal(gemini.sessionId, 'gem-999')
  assert.equal(gemini.text, 'Gemini response text')

  const opencode = parseOpencodeOutput([
    JSON.stringify({ type: 'step_start', sessionID: 'oc-777' }),
    JSON.stringify({ type: 'text', sessionID: 'oc-777', part: { text: 'Hello ' } }),
    JSON.stringify({ type: 'text', sessionID: 'oc-777', part: { text: 'OpenCode' } }),
  ].join('\n'))
  assert.equal(opencode.ok, true)
  assert.equal(opencode.sessionId, 'oc-777')
  assert.equal(opencode.text, 'Hello OpenCode')
})

test('RouterStore manages cooldowns with backoff and persists run ledger', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-test-'))
  try {
    const filePath = join(dir, 'state.json')
    const store = new RouterStore({ filePath, cooldownMs: 5000 })
    const key = routeKey({ kind: 'dsh', provider: 'open-design', model: 'kimi-k2.7-code' })
    assert.equal(store.checkHealth(key, 1000).available, true)

    store.recordFailure(key, '429 rate limit', 1000)
    const h1 = store.checkHealth(key, 2000)
    assert.equal(h1.available, false)
    assert.equal(h1.remainingMs, 4000)

    store.upsertRun({
      runId: 'rt-1111',
      description: 'Test run',
      tier: 'T2',
      backend: 'codex',
      sessionId: 'thread-1',
      status: 'completed',
    })

    const reloaded = new RouterStore({ filePath, cooldownMs: 5000 })
    assert.equal(reloaded.findRun('rt-1111')?.sessionId, 'thread-1')
    assert.equal(reloaded.checkHealth(key, 2000).available, false)
    assert.equal(reloaded.clearCooldowns(key), 1)
    assert.equal(reloaded.checkHealth(key, 2000).available, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Cordis Host integration: registers 4 tools, plans routes, dispatches DSH subagent with failover, and continues', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-host-'))
  try {
    const registered = new Map()
    const sections = []
    const listeners = new Map()
    const activations = []
    const sentMessages = []
    let failFirstActivation = true

    const fakeAgent = {
      id: 'lead-1',
      cwd: dir,
      session: {
        header: { cwd: dir, agentOptions: { provider: 'gemini', model: 'gemini-4-hydrogen-high' } },
        snapshotEvents: () => [
          {
            type: 'subagent/model-selection-policy',
            data: {
              allowedModels: [
                { provider: 'open-design', model: 'deepseek-v4.1-flash-eco' },
                { provider: 'open-design', model: 'glm-5.3-flash' },
                { provider: 'open-design', model: 'kimi-k2.7-code' },
                { provider: 'gemini', model: 'gemini-4-hydrogen-high' },
              ],
            },
          },
        ],
      },
    }

    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => {
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'open-design' }, { id: 'gemini' }],
            listModels: async (pid) => {
              if (pid === 'open-design') {
                return [
                  { id: 'deepseek-v4.1-flash-eco' },
                  { id: 'glm-5.3-flash' },
                  { id: 'kimi-k2.7-code' },
                ]
              }
              return [{ id: 'gemini-4-hydrogen-high' }]
            },
          }
        }
        return undefined
      },
      on(ev, fn) {
        listeners.set(ev, fn)
      },
      tools: {
        register(def) { registered.set(def.name, def); return () => registered.delete(def.name) },
        get(name) { return registered.get(name) },
      },
      systemPrompt: {
        section(sec) { sections.push(sec) },
      },
      agents: {
        get: (id) => id === 'child-1' ? { id: 'child-1', status: 'idle', inbox: { nextTurn: [{ id: 'msg-1' }], nextStep: [] }, followup() {}, steer() {} } : undefined,
      },
      subagents: {
        rootOf: () => ({ id: 'lead-1' }),
        listDescendants: async () => [{ id: 'child-1', path: 'agent-1', kind: 'child', mode: 'continuable' }],
        async startActivation(req) {
          activations.push(req)
          if (failFirstActivation) {
            failFirstActivation = false
            throw new Error('simulated transient 503 on primary')
          }
          return { name: 'agent-1' }
        },
        async sendMessage(_parent, targetId, content) {
          sentMessages.push({ targetId, content })
          return 'msg-1'
        },
      },
    }

    apply(fakeCtx, { ledgerFile: join(dir, 'state.json'), preferBackend: 'dsh' })

    assert.ok(registered.has('router_plan'))
    assert.ok(registered.has('router_dispatch'))
    assert.ok(registered.has('router_continue'))
    assert.ok(registered.has('router_status'))
    assert.ok(sections[0].text({}).includes('router_dispatch'))

    // Plan T1
    const planRes = await registered.get('router_plan').execute(
      { task: 'Summarize all README files' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(planRes.classification.tier, 'T1')
    assert.equal(planRes.candidates[0].key, 'dsh:open-design/deepseek-v4.1-flash-eco')

    // Dispatch T1 -> primary fails once, automatically fails over to glm-5.3-flash!
    const dispRes = await registered.get('router_dispatch').execute(
      { description: 'Summarize READMEs', prompt: 'Summarize all README files', backend: 'dsh' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(dispRes.ok, true)
    assert.equal(dispRes.mode, 'dsh-subagent')
    assert.equal(dispRes.route, 'open-design/glm-5.3-flash')
    assert.equal(activations.length, 2)

    // Continue via router_continue
    const contRes = await registered.get('router_continue').execute(
      { run_id: dispRes.runId, message: 'Include line counts too' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(contRes.ok, true)
    assert.equal(sentMessages.length, 1)

    // Check status shows cooldown for the failed primary
    const statusRes = await registered.get('router_status').execute({ action: 'overview' })
    assert.equal(statusRes.cooldowns.length, 1)
    assert.equal(statusRes.cooldowns[0].key, 'dsh:open-design/deepseek-v4.1-flash-eco')

    // Ensure resolveWindowsCmdShim is callable on non-cmd paths
    assert.deepEqual(resolveWindowsCmdShim('node', ['-v']), { command: 'node', args: ['-v'] })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
