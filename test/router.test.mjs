import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { Config as RouterConfig, apply, toLosslessJson } from '../index.js'
import { buildBaseConfig, sanitizeConfigInput } from '../lib/config-normalize.js'
import { isPeakWindowNow, readContextPressure, readCostMeterSnapshot } from '../lib/integrations.js'
import { TYPERT } from '../lib/typert.host.js'
import { RPC_ENDPOINTS, contractVersion } from '../lib/rpc-contract.js'
import { classifyError, shouldEscalateAfter } from '../lib/error-classify.js'
import { classifyTask, mergeTierPolicies, nextEscalationTier, recommendCatalogRoutes } from '../lib/classifier.js'
import { selectCliCandidates } from '../lib/router/cli-select.js'
import { buildDoctorReport } from '../lib/router/doctor.js'
import { permissionModeForTier } from '../lib/router/tools.js'
import { buildLegacyDoctorReport } from '../lib/diagnose-fallback.js'
import { applyEcosystemPolicies } from '../lib/router/policy.js'
import { isLocalProviderId, listLocalProviderIds, resolveLocalModelRoutes } from '../lib/router/local-models.js'
import { buildPresetConfig, buildExportPayload, parseImportPayload, PRESET_NAMES } from '../lib/config-presets.js'
import { migrateConfig } from '../lib/config-normalize.js'
import { CONFIG_VERSION } from '../lib/defaults.js'
import {
  TIER_LAYOUT_PRESETS,
  applyTierLayoutPreset,
  nextNormalTier,
  nextTopRange,
  normalizeTierEntries,
  resolveTierRef,
  tierBand,
  tierKeyForScoring,
  validateTierEntries,
} from '../lib/tier-presets.js'
import { buildMarketIndex } from '../scripts/generate-market-index.mjs'
import { applyCapabilityPolicy, inferTaskRequirements, lookupCapabilities } from '../lib/model-capabilities.js'
import { buildEvalReport, evalReportToCsv } from '../lib/eval-routing.js'
import { listSessions, pruneSessions } from '../lib/sessions.js'
import { assertPathWithin, isPathWithin, redactSecrets, redactText } from '../lib/guardrails.js'
import { acquireWorktreeLock, isStaleLock, releaseWorktreeLock, worktreeLockPath } from '../lib/worktree-lock.js'
import {
  EMPTY_DSH_ROUTE_INPUT,
  appendDshRoute,
  hasDshRoute,
  moveListItem,
  normalizeDshRouteInput,
} from '../lib/route-edit.js'
import {
  cleanupIsolatedWorktree,
  createIsolatedWorktree,
  inspectWorktreeDiff,
  mergeIsolatedWorktree,
  readWorktreePatch,
} from '../lib/worktree.js'
import {
  buildCliInvocation,
  cliBinaryName,
  discoverCliModels,
  parseAntigravityOutput,
  parseClaudeOutput,
  parseCodexOutput,
  parseGeminiOutput,
  parseOpencodeOutput,
  resolveWindowsCmdShim,
} from '../lib/cli-runners.js'
import { RouterStore, rankCandidatesWithMetrics, routeKey } from '../lib/ledger.js'
import { RouterJobRunner } from '../lib/job-runner.js'
import { CliTaskQueue } from '../lib/task-queue.js'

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

test('classifier dampens negated and pasted-code keyword hits with explainable signals', () => {
  const negated = classifyTask({ task: 'No security vulnerabilities; just summarize the diff' })
  assert.equal(negated.domain, 'research')
  assert.equal(negated.tier, 'T1')
  assert.ok(!negated.signals.some(signal => signal.id === 'hard'))
  assert.ok(negated.reasons.some(reason => reason.includes('lightweight')))

  const fenced = classifyTask({ task: 'Explain this failure:\n```\nfatal: deadlock in concurrency layer\n```' })
  assert.equal(fenced.tier, 'T1')
  assert.ok(!fenced.signals.some(signal => signal.id === 'hard'))
  assert.ok(fenced.signals.some(signal => signal.id === 'code_block' && signal.delta === 0))
})

test('classifier applies domain weights and uses low confidence to promote near the T3 boundary', () => {
  const code = classifyTask({ task: 'Explain the concurrency architecture', domain: 'code' })
  const research = classifyTask({ task: 'Explain the concurrency architecture', domain: 'research' })
  assert.equal(code.tier, 'T3')
  assert.equal(research.tier, 'T2')
  assert.ok(code.score > research.score)
  assert.ok(Number.isFinite(code.confidenceScore))
  assert.ok(code.signals.some(signal => signal.id === 'hard' && signal.delta > 0))

  const boundary = classifyTask({
    task: 'Implement updates for src/a.js, src/b.js, src/c.js, src/d.js ' + 'x'.repeat(1520),
  })
  assert.equal(boundary.tier, 'T3')
  assert.equal(boundary.promoted, true)
  assert.equal(boundary.tierBeforePromotion, 'T2')
  assert.equal(boundary.confidence, 'low')
  assert.ok(boundary.reasons.some(reason => reason.includes('promoted to T3')))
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

  const antigravity = parseAntigravityOutput(JSON.stringify({
    conversation_id: 'ag-555',
    status: 'SUCCESS',
    response: 'Antigravity done.',
    duration_seconds: 3.2,
    usage: { input_tokens: 10, output_tokens: 5 },
  }))
  assert.equal(antigravity.ok, true)
  assert.equal(antigravity.sessionId, 'ag-555')
  assert.equal(antigravity.text, 'Antigravity done.')
  assert.equal(antigravity.usage.output_tokens, 5)

  const antigravityError = parseAntigravityOutput(JSON.stringify({
    conversation_id: 'ag-556',
    status: 'CANCELLED',
    error: 'cancelled by user',
  }))
  assert.equal(antigravityError.ok, false)
  assert.equal(antigravityError.error, 'cancelled by user')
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
          return { name: 'agent-1', childId: 'child-1' }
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
    assert.ok(Number.isFinite(sections[0].order))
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

test('Typert RPC live config updates take effect immediately without restart and reset cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-rpc-'))
  try {
    const registered = new Map()
    const provided = new Map()
    const typertRegistered = []
    const fakeAgent = {
      id: 'lead-rpc',
      cwd: dir,
      session: {
        header: { cwd: dir, agentOptions: { provider: 'open-design', model: 'deepseek-v4.1-flash-eco' } },
        snapshotEvents: () => [{
          type: 'subagent/model-selection-policy',
          data: {
            allowedModels: [
              { provider: 'open-design', model: 'deepseek-v4.1-flash-eco' },
              { provider: 'open-design', model: 'glm-5.3-flash' },
            ],
          },
        }],
      },
    }

    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'open-design', name: 'open-design' }],
        listModels: async () => [
          { id: 'deepseek-v4.1-flash-eco', name: 'deepseek-v4.1-flash-eco', reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } },
          { id: 'glm-5.3-flash', name: 'glm-5.3-flash' },
        ],
      } : undefined,
      provide(key, val) { provided.set(key, val) },
      inject(_deps, fn) { fn({ typert: { getPackage: () => undefined, register: (t) => typertRegistered.push(t) } }) },
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }

    apply(fakeCtx, { ledgerFile: join(dir, 'state.json'), preferBackend: 'dsh' })

    assert.equal(TYPERT.invocations.length, RPC_ENDPOINTS.length)
    assert.equal(typertRegistered.length, 1)
    const rpc = provided.get('dsh-agent-router')
    assert.ok(rpc && rpc.typertRemote.namespace === 'dsh-agent-router')
    assert.equal(typeof rpc.diagnose, 'function')
    assert.equal(typeof rpc.checkUpdate, 'function')
    const rpcDoctor = await rpc.diagnose()
    assert.ok(Array.isArray(rpcDoctor.checks))
    assert.ok(rpcDoctor.checks.some(chk => chk.id === 'dsh-catalog'))

    const initial = await rpc.getState()
    assert.equal(initial.hasCustomOverride, false)
    assert.equal(initial.catalog[0].models.length, 2)

    // Save custom T1 order putting glm-5.3-flash first
    const nextCfg = structuredClone(initial.config)
    nextCfg.tiers.T1.dsh = [{ provider: 'open-design', model: 'glm-5.3-flash', note: 'UI preferred' }]
    const saved = await rpc.saveConfig({ config: nextCfg })
    assert.equal(saved.ok, true)

    const planAfter = await registered.get('router_plan').execute(
      { task: 'Summarize docs' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(planAfter.candidates[0].key, 'dsh:open-design/glm-5.3-flash')

    const reset = await rpc.resetConfig()
    assert.equal(reset.ok, true)
    const planReset = await registered.get('router_plan').execute(
      { task: 'Summarize docs' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(planReset.candidates[0].key, 'dsh:open-design/deepseek-v4.1-flash-eco')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('client.js registers detail & row config slots and renders without errors', async () => {
  let loadedModule = null
  const prevWindow = globalThis.window
  globalThis.window = {
    __ModuleLoader__: {
      load(def) { loadedModule = def },
    },
  }
  try {
    await import('../client.js')
    assert.ok(loadedModule && loadedModule.id === 'dsh-agent-router')

    const fakeReact = {
      createElement(type, props, ...children) {
        return { type, props: props ?? {}, children: children.flat(Infinity) }
      },
      useEffect() {},
      useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
    }
    const mod = loadedModule.factory((id) => {
      if (id === 'react') return fakeReact
      throw new Error('unexpected require: ' + id)
    })

    let dictZh = {}
    const slots = []
    const clientCtx = {
      effect(fn) { return fn() },
      get: () => undefined,
      locale: {
        register(_ns, dicts) { dictZh = dicts.zh; return () => {} },
        bind: () => (key, params) => {
          const tpl = dictZh[key]
          assert.ok(tpl !== undefined, `missing zh locale key: ${key}`)
          return params ? tpl.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? '')) : tpl
        },
      },
      slots: {
        inject(_slot, register) { return register() },
        register(reg, comp) { slots.push({ reg, comp }); return () => {} },
      },
    }

    mod.apply(clientCtx)
    assert.equal(slots.length, 6)
    assert.equal(slots[0].reg.name, 'plugins.bundle.config')
    assert.equal(slots[0].reg.key, 'dsh-agent-router')
    assert.equal(slots[1].reg.name, 'plugins.row.config')
    assert.equal(slots[1].reg.key, 'dsh-agent-router#agent-router')
    assert.deepEqual(
      slots.slice(2).map(slot => slot.reg.key),
      ['router_dispatch', 'router_plan', 'router_continue', 'router_status'],
    )
    for (const slot of slots.slice(2)) assert.equal(slot.reg.name, 'tool.call.toolview')

    const summaryRendered = slots[0].comp({ view: 'summary' })
    assert.ok(summaryRendered && summaryRendered.type)
    const rendered = slots[0].comp({ view: 'page' })
    assert.ok(rendered && rendered.type)

    const tvRendered = slots[2].comp({
      phase: 'result',
      block: {
        call: { args: { object: { description: 'Audit auth', tier: 'T4' } } },
        value: { ok: true, mode: 'cli', tier: 'T4', backend: 'claude', model: 'opus', durationMs: 420, output: 'Clean.' },
      },
    })
    assert.ok(tvRendered && tvRendered.type)

    const planRendered = slots[3].comp({ phase: 'prepared', block: { args: { object: { task: 'Fix login bug' } } } })
    assert.ok(planRendered && planRendered.type)
    const statusRendered = slots[5].comp({ phase: 'result', block: { call: { args: { object: { action: 'overview' } } }, value: { ok: true, action: 'overview' } } })
    assert.ok(statusRendered && statusRendered.type)
  } finally {
    globalThis.window = prevWindow
  }
})

test('buildCliInvocation passes explicit model, provider, and effort flags per CLI', () => {
  const codex = buildCliInvocation({
    backend: 'codex',
    prompt: 'Fix bug',
    cwd: '/tmp/repo',
    model: 'cpa-gui/claude-opus-4-6-thinking',
    effort: 'high',
    permissionMode: 'workspace-write',
  })
  assert.ok(codex.rawArgs.includes('-m'))
  assert.ok(codex.rawArgs.includes('claude-opus-4-6-thinking'))
  assert.ok(codex.rawArgs.includes('model_provider="cpa-gui"'))
  assert.ok(codex.rawArgs.includes('model_reasoning_effort="high"'))

  const claude = buildCliInvocation({
    backend: 'claude',
    prompt: 'Review diff',
    cwd: '/tmp/repo',
    model: 'claude-sonnet-4-6',
    effort: 'max',
    permissionMode: 'read-only',
  })
  assert.ok(claude.rawArgs.includes('--model'))
  assert.ok(claude.rawArgs.includes('claude-sonnet-4-6'))
  assert.ok(claude.rawArgs.includes('--effort'))
  assert.ok(claude.rawArgs.includes('max'))
  assert.ok(claude.rawArgs.includes('plan'))
  assert.ok(claude.rawArgs.includes('--permission-prompts'))

  const gemini = buildCliInvocation({
    backend: 'gemini',
    prompt: 'Check logs',
    cwd: '/tmp/repo',
    model: 'gemini-3.8-flash-high',
    permissionMode: 'read-only',
  })
  assert.ok(gemini.rawArgs.includes('--skip-trust'))
  assert.equal(gemini.env.GEMINI_CLI_NO_RELAUNCH, '1')

  const opencode = buildCliInvocation({
    backend: 'opencode',
    prompt: 'Write test',
    cwd: '/tmp/repo',
    model: 'antigravity-manager/gemini-4-hydrogen-high',
    effort: 'high',
  })
  assert.ok(opencode.rawArgs.includes('-m'))
  assert.ok(opencode.rawArgs.includes('antigravity-manager/gemini-4-hydrogen-high'))
  assert.ok(opencode.rawArgs.includes('--variant'))
  assert.ok(opencode.rawArgs.includes('high'))

  const antigravity = buildCliInvocation({
    backend: 'antigravity',
    prompt: 'Review the diff',
    cwd: '/tmp/repo',
    model: 'gemini-4-hydrogen-high',
    effort: 'high',
    permissionMode: 'read-only',
    resumeSessionId: 'ag-555',
  })
  assert.ok(antigravity.rawArgs.includes('-p'))
  assert.ok(antigravity.rawArgs.includes('--output-format'))
  assert.ok(antigravity.rawArgs.includes('json'))
  assert.ok(antigravity.rawArgs.includes('--mode'))
  assert.ok(antigravity.rawArgs.includes('plan'))
  assert.ok(antigravity.rawArgs.includes('--model'))
  assert.ok(antigravity.rawArgs.includes('--effort'))
  assert.ok(antigravity.rawArgs.includes('--conversation'))
  assert.equal(cliBinaryName('antigravity'), 'agy')
  assert.equal(cliBinaryName('claude'), 'claude')
})

test('discoverCliModels reads local CLI defaults and model lists safely', () => {
  const discovered = discoverCliModels()
  assert.ok('claude' in discovered && 'codex' in discovered && 'gemini' in discovered && 'opencode' in discovered)
  assert.ok('antigravity' in discovered)
  assert.ok(Array.isArray(discovered.codex.models))
  assert.ok(Array.isArray(discovered.opencode.models))
  assert.ok(Array.isArray(discovered.antigravity.models))
})

test('dsh-cost-meter & dsh-context integrations drive peak/budget routing and context offloading hints', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-eco-'))
  try {
    const registered = new Map()
    const fakeAgent = {
      id: 'lead-eco',
      cwd: dir,
      model: { contextWindow: 100_000 },
      session: {
        header: { cwd: dir, agentOptions: { provider: 'gemini', model: 'gemini-4-hydrogen-high' } },
        snapshotEvents: () => [
          {
            type: 'subagent/model-selection-policy',
            data: {
              allowedModels: [
                { provider: 'open-design', model: 'deepseek-v4.1-flash-eco' },
                { provider: 'open-design', model: 'glm-5.3-flash' },
                { provider: 'gemini', model: 'gemini-4-hydrogen-high' },
              ],
            },
          },
          {
            type: 'assistant/message',
            data: {
              usage: { inputTokens: 60_000, cacheReadTokens: 15_000, cacheWriteTokens: 0, outputTokens: 2_000 },
            },
          },
        ],
      },
    }

    // Simulate Beijing weekday 10:00 AM UTC+8 (2026-11-27 02:00 UTC -> 10:00 Beijing)
    const peakTime = Date.UTC(2026, 10, 27, 2, 0, 0)
    assert.equal(isPeakWindowNow([{ start: 9, end: 12 }], [], peakTime), true)

    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => {
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'open-design' }, { id: 'gemini' }],
            listModels: async (pid) => pid === 'open-design'
              ? [{ id: 'deepseek-v4.1-flash-eco' }, { id: 'glm-5.3-flash' }]
              : [{ id: 'gemini-4-hydrogen-high' }],
          }
        }
        if (name === 'costMeter') {
          return {
            async getLocalState() {
              return {
                budgetUsed: 95,
                today: { cost: 4.5 },
                month: { cost: 95 },
                config: {
                  currency: 'USD',
                  symbol: '$',
                  budget: { enabled: true, amount: 100, period: 'month' },
                  peakEnabled: true,
                  peakWindows: [{ start: 0, end: 24 }],
                  peakHolidays: [],
                },
              }
            },
          }
        }
        return undefined
      },
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }

    apply(fakeCtx, { ledgerFile: join(dir, 'state.json'), preferBackend: 'dsh', budgetGuard: true, peakAvoidance: true })

    const costSnap = await readCostMeterSnapshot(fakeCtx)
    assert.equal(costSnap.available, true)
    assert.equal(costSnap.budget.nearLimit, true)

    const ctxSnap = await readContextPressure(fakeAgent, fakeCtx)
    assert.equal(ctxSnap.available, true)
    assert.equal(ctxSnap.high, true)

    const planT1 = await registered.get('router_plan').execute(
      { task: 'Summarize logs', tier: 'T1', prefer_backend: 'dsh' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    // Peak avoidance moves glm-5.3-flash ahead of deepseek-v4.1-flash-eco when peak is active on weekdays
    if (planT1.costMeter?.peak?.isPeak) {
      assert.equal(planT1.candidates[0].key, 'dsh:open-design/glm-5.3-flash')
    }
    assert.ok(planT1.ecosystemNotes.some(n => n.includes('context-pressure')))

    const planT3 = await registered.get('router_plan').execute(
      { task: 'Complex refactor', tier: 'T3', prefer_backend: 'auto' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.ok(planT3.ecosystemNotes.some(n => n.includes('budget near limit')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('toLosslessJson strips undefined/NaN/-0 and router_plan returns strictly lossless JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-lossless-'))
  try {
    const cleaned = toLosslessJson({ a: 1, b: undefined, c: -0, d: Number.NaN, arr: [1, undefined, { x: undefined, y: 'ok' }] })
    assert.deepEqual(cleaned, { a: 1, c: 0, d: null, arr: [1, null, { y: 'ok' }] })
    assert.equal(Object.hasOwn(cleaned, 'b'), false)

    const registered = new Map()
    const fakeAgent = {
      id: 'lead-lossless',
      cwd: dir,
      session: {
        header: { cwd: dir },
        requestHeader: () => ({ config: { provider: 'anthropic', model: 'claude-sonnet-4-6' } }),
        snapshotEvents: () => [{
          type: 'subagent/model-selection-policy',
          data: {
            allowedModels: [
              { provider: 'anthropic', model: 'claude-haiku-4-5' },
              { provider: 'anthropic', model: 'claude-sonnet-4-6' },
            ],
          },
        }],
      },
    }
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'anthropic' }],
        listModels: async () => [{ id: 'claude-haiku-4-5' }, { id: 'claude-sonnet-4-6' }],
      } : undefined,
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(fakeCtx, { ledgerFile: join(dir, 'state.json') })

    // DSH rejects output schemas whose required keys are not declared in properties.
    for (const [name, def] of registered) {
      const schema = def.output?.schema
      if (!schema?.required) continue
      const declared = Object.keys(schema.properties || {})
      const missing = schema.required.filter(key => !declared.includes(key))
      assert.deepEqual(missing, [], `${name} output.schema required keys must be declared in properties`)
    }

    const plan = await registered.get('router_plan').execute(
      { task: 'Search and summarize all config files' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    // Every property on every object must be non-undefined (DSH lossless JSON contract)
    const walkCheck = (val) => {
      assert.notEqual(val, undefined)
      if (val && typeof val === 'object') {
        for (const v of Object.values(val)) walkCheck(v)
      }
    }
    walkCheck(plan)
    // Dynamic catalog auto-synthesis should pick claude-haiku-4-5 for T1 on a non-open-design provider!
    assert.equal(plan.candidates[0].key, 'dsh:anthropic/claude-haiku-4-5')

    await assert.rejects(
      registered.get('router_plan').execute({}, { agent: fakeAgent, signal: new AbortController().signal }),
      (err) => err.code === 'invalid_arguments' && err.issues.some(issue => issue.path === 'task'),
    )
    await assert.rejects(
      registered.get('router_plan').execute({ task: 'x', tier: 'T9' }, { agent: fakeAgent, signal: new AbortController().signal }),
      (err) => err.code === 'invalid_arguments' && err.issues.some(issue => issue.path === 'tier'),
    )
    await assert.rejects(
      registered.get('router_status').execute({ action: 'nope' }, {}),
      (err) => err.code === 'invalid_arguments' && err.issues.some(issue => issue.path === 'action'),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('subagent/end matches dispatched DSH run via childId and records completion & summary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-subend-'))
  try {
    const registered = new Map()
    const listeners = new Map()
    const fakeAgent = {
      id: 'lead-end',
      cwd: dir,
      session: {
        header: { cwd: dir },
        requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-chat' } }),
        snapshotEvents: () => [],
      },
    }
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'deepseek-account' }],
        listModels: async () => [{ id: 'deepseek-chat' }],
      } : undefined,
      on(ev, fn) { listeners.set(ev, fn) },
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {
        resolveMaxDepth: () => 2,
        async startActivation() {
          return { name: 'agent-9', childId: 'sess-child-uuid-9', result: Promise.resolve({ output: [], stopReason: 'completed' }) }
        },
      },
    }
    apply(fakeCtx, { ledgerFile: join(dir, 'state.json'), preferBackend: 'dsh' })

    const disp = await registered.get('router_dispatch').execute(
      { description: 'Summarize logs', prompt: 'Summarize logs', backend: 'dsh', tier: 'T1' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(disp.ok, true)
    assert.equal(disp.childId, 'sess-child-uuid-9')

    // DSH emits subagent/end with `id` (childId), without `name`
    listeners.get('subagent/end')({
      id: 'sess-child-uuid-9',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'Done summarizing 12 log files.' }],
    })

    const runsRes = await registered.get('router_status').execute({ action: 'runs', limit: 5 })
    assert.equal(runsRes.runs[0].status, 'completed')
    assert.ok(runsRes.runs[0].summary.includes('Done summarizing'))
    const overview = await registered.get('router_status').execute({ action: 'overview' })
    assert.equal(overview.stats.succeeded, 1)
    assert.equal(overview.stats.running, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('discoverCliModels parses opencode.jsonc with comments & trailing commas, and buildCliInvocation hardens flags', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'dsh-router-home-'))
  try {
    const ocDir = join(fakeHome, '.config', 'opencode')
    mkdirSync(ocDir, { recursive: true })
    writeFileSync(join(ocDir, 'opencode.jsonc'), `{
      // default model comment
      "model": "custom/my-coder",
      "provider": {
        "custom": {
          "models": {
            "my-coder": { "name": "My Coder" }, /* block comment */
            "my-fast": { "name": "My Fast" },
          },
        },
      },
    }`, 'utf8')

    const agDir = join(fakeHome, '.gemini', 'antigravity-cli')
    mkdirSync(agDir, { recursive: true })
    writeFileSync(join(agDir, 'settings.json'), JSON.stringify({
      model: 'gemini-4-hydrogen-high',
      customModelsConfig: {
        customModels: {
          'gemini-4-argon': { modelId: 'gemini-4-argon', label: 'Gemini 4 Argon' },
        },
      },
    }), 'utf8')

    const prevOc = process.env.OPENCODE_CONFIG
    delete process.env.OPENCODE_CONFIG
    const prevXdg = process.env.XDG_CONFIG_HOME
    delete process.env.XDG_CONFIG_HOME
    try {
      const discovered = discoverCliModels(fakeHome)
      assert.equal(discovered.opencode.defaultModel, 'custom/my-coder')
      assert.ok(discovered.opencode.models.includes('custom/my-fast'))
      assert.equal(discovered.antigravity.defaultModel, 'gemini-4-hydrogen-high')
      assert.ok(discovered.antigravity.models.includes('gemini-4-argon'))
    } finally {
      if (prevOc !== undefined) process.env.OPENCODE_CONFIG = prevOc
      if (prevXdg !== undefined) process.env.XDG_CONFIG_HOME = prevXdg
    }

    const ocReadOnly = buildCliInvocation({
      backend: 'opencode',
      prompt: '- leading dash prompt',
      cwd: fakeHome,
      permissionMode: 'read-only',
    })
    assert.ok(ocReadOnly.rawArgs.includes('--agent'))
    assert.ok(ocReadOnly.rawArgs.includes('plan'))
    assert.ok(ocReadOnly.rawArgs.includes('--'))

    const claudeDash = buildCliInvocation({
      backend: 'claude',
      prompt: '- leading dash prompt',
      cwd: fakeHome,
    })
    assert.equal(claudeDash.stdinText, '- leading dash prompt')
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test('recommendCatalogRoutes selects appropriate models per tier and heterogeneous family for T4', () => {
  const catalog = [
    { id: 'openai', models: [{ id: 'gpt-4o-mini' }, { id: 'o3-pro' }] },
    { id: 'anthropic', models: [{ id: 'claude-haiku' }, { id: 'claude-sonnet-4-6' }, { id: 'claude-opus-4-6' }] },
  ]
  const t1 = recommendCatalogRoutes(catalog, { tier: 'T1' })
  assert.ok(['gpt-4o-mini', 'claude-haiku'].includes(t1[0].model))
  const t4 = recommendCatalogRoutes(catalog, { tier: 'T4', parentRoute: { provider: 'openai', model: 'o3-pro' } })
  assert.equal(t4[0].model, 'claude-opus-4-6')
})

test('createIsolatedWorktree + inspectWorktreeDiff tracks committed changes against baseCommit', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'dsh-router-wt-'))
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
    writeFileSync(join(repoDir, 'a.txt'), 'hello\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

    const wt = await createIsolatedWorktree({ cwd: repoDir, runId: 'rt-wt-1' })
    try {
      writeFileSync(join(wt.worktreePath, 'a.txt'), 'hello world\n', 'utf8')
      execFileSync('git', ['add', 'a.txt'], { cwd: wt.worktreePath, stdio: 'ignore' })
      execFileSync('git', ['commit', '-m', 'agent change'], { cwd: wt.worktreePath, stdio: 'ignore' })

      const diff = await inspectWorktreeDiff(wt)
      assert.equal(diff.aheadCount, 1)
      assert.ok(diff.diffStat.includes('a.txt'))

      const fullPatch = await readWorktreePatch(wt)
      assert.equal(fullPatch.aheadCount, 1)
      assert.ok(fullPatch.files.includes('a.txt'))
      assert.ok(fullPatch.patch.includes('+hello world'))

      const merged = await mergeIsolatedWorktree(wt, { strategy: 'squash', commitMessage: 'squash agent change', cleanup: true })
      assert.equal(merged.merged, true)
      assert.equal(merged.cleaned, true)
      assert.ok(merged.files.includes('a.txt'))
    } finally {
      await cleanupIsolatedWorktree({ ...wt, deleteBranch: true })
    }
  } finally {
    rmSync(repoDir, { recursive: true, force: true })
  }
})

test('Config Standard Schema, volatile updates, and configEditor persistence work seamlessly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-cfg-'))
  try {
    assert.equal(RouterConfig[Symbol.for('schemastery')], true)
    const validated = RouterConfig['~standard'].validate({
      preferBackend: 'cli',
      cooldownMs: 45000,
      maxConcurrentCli: 5,
      adaptiveRanking: true,
    })
    assert.ok(!validated.issues && validated.value)
    // Tier defaults are materialized for the Settings form and can be partially overridden.
    const tierDefaults = validated.value.tiers.get()
    assert.equal(tierDefaults.T1.escalateTo, 'T2')
    assert.ok(tierDefaults.T1.dsh.length > 0 && tierDefaults.T1.cli.length > 0)
    const overridden = RouterConfig['~standard'].validate({ tiers: { T2: { dsh: [] } } }).value.tiers.get()
    assert.deepEqual(overridden.T2.dsh, [])
    const withAntigravity = RouterConfig['~standard'].validate({
      tiers: { T1: { cli: [{ backend: 'antigravity', model: 'gemini-4-hydrogen-high' }] } },
    })
    assert.ok(!withAntigravity.issues)
    assert.equal(withAntigravity.value.tiers.get().T1.cli[0].backend, 'antigravity')
    assert.ok(overridden.T2.cli.length > 0)
    assert.equal(overridden.T3.escalateTo, null)

    const entry = { options: { id: 'agent-router', config: {} } }
    const registered = new Map()
    let providedRpc = null
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      fiber: { entry },
      get: (name) => {
        if (name === 'configEditor') {
          return {
            entries: () => [entry],
            async edit(targetEntry, fn) {
              assert.equal(targetEntry, entry)
              const next = fn(entry.options.config, {})
              assert.deepEqual(
                Object.keys(next).filter(key => next[key] === undefined),
                [],
                'configEditor payload must not contain undefined keys',
              )
              entry.options.config = next
            },
          }
        }
        return undefined
      },
      provide(name, svc) { if (name === 'dsh-agent-router') providedRpc = svc },
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }

    const parsedConfig = RouterConfig['~standard'].validate({ ledgerFile: join(dir, 'state.json') }).value
    apply(fakeCtx, parsedConfig)

    // Volatile ref update should sync immediately
    parsedConfig.cooldownMs[Symbol.for('cosmokit.volatile.write')](90_000)
    const statusBefore = await registered.get('router_status').execute({ action: 'config' })
    assert.equal(statusBefore.configSource, 'default')
    assert.equal(statusBefore.config.cooldownMs, 90_000)

    // Saving via RPC should persist via configEditor into entry.options.config
    const saved = await providedRpc.saveConfig({ config: { preferBackend: 'cli', cooldownMs: 60_000 } })
    assert.equal(saved.ok, true)
    assert.equal(saved.configSource, 'profile-patch')
    assert.equal(entry.options.config.preferBackend, 'cli')
    assert.equal(saved.config.maxRuns, 200, 'saveConfig must preserve maxRuns')
    assert.equal(saved.config.ledgerFile, join(dir, 'state.json'), 'saveConfig must preserve ledgerFile')

    const clamped = await providedRpc.saveConfig({
      config: { cooldownMs: 1000, defaultTimeoutMs: 5000, maxRuns: 5000, ledgerFile: join(dir, 'custom-ledger.json') },
    })
    assert.equal(clamped.config.cooldownMs, 5000)
    assert.equal(clamped.config.defaultTimeoutMs, 10_000)
    assert.equal(clamped.config.maxRuns, 2000)
    assert.equal(clamped.config.ledgerFile, join(dir, 'custom-ledger.json'))

    const statusAfter = await registered.get('router_status').execute({ action: 'config' })
    assert.equal(statusAfter.configSource, 'profile-patch')
    assert.equal(statusAfter.config.preferBackend, 'cli')

    const reset = await providedRpc.resetConfig()
    assert.equal(reset.ok, true)
    assert.equal(reset.configSource, 'default')
    assert.deepEqual(entry.options.config, {})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runtime config normalization keeps ledger fields and uses one set of limits', () => {
  const base = buildBaseConfig({
    ledgerFile: '  /tmp/router-ledger.json  ',
    maxRuns: 50,
    cooldownMs: 1000,
    defaultTimeoutMs: 5000,
    maxConcurrentCli: 99,
  })
  assert.equal(base.ledgerFile, '/tmp/router-ledger.json')
  assert.equal(base.maxRuns, 50)
  assert.equal(base.cooldownMs, 5000)
  assert.equal(base.defaultTimeoutMs, 10_000)
  assert.equal(base.maxConcurrentCli, 16)

  const kept = sanitizeConfigInput({ preferBackend: 'cli' }, base)
  assert.equal(kept.preferBackend, 'cli')
  assert.equal(kept.ledgerFile, '/tmp/router-ledger.json')
  assert.equal(kept.maxRuns, 50)

  const cleared = sanitizeConfigInput({ ledgerFile: '   ', maxRuns: 5000 }, base)
  assert.equal(cleared.ledgerFile, undefined)
  assert.equal(cleared.maxRuns, 2000)
})

test('CliTaskQueue enforces bounded concurrency, cancellation, and parent disposal cleanup', async () => {
  const queue = new CliTaskQueue({ maxConcurrent: 1 })
  let active = 0
  let maxSeen = 0
  const events = []

  const p1 = new Promise((resolve) => {
    queue.enqueue({
      runId: 'rt-q1',
      parentSessionId: 'sess-p1',
      description: 'Job 1',
      tier: 'T2',
      backend: 'codex',
      execute: async ({ signal, updateProgress }) => {
        active++
        maxSeen = Math.max(maxSeen, active)
        updateProgress('working')
        await new Promise((r, rej) => {
          const t = setTimeout(r, 40)
          signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')) }, { once: true })
        })
        active--
        return { ok: true }
      },
      onDone: (job) => { events.push(job.runId + ':' + job.status); resolve() },
    })
  })

  const q2 = queue.enqueue({
    runId: 'rt-q2',
    parentSessionId: 'sess-p1',
    description: 'Job 2',
    tier: 'T2',
    backend: 'codex',
    execute: async () => ({ ok: true }),
    onDone: (job) => events.push(job.runId + ':' + job.status),
  })
  assert.equal(q2.status, 'queued')

  // Cancel queued job before slot frees
  const cancelled = queue.cancel('rt-q2', 'test cancel')
  assert.equal(cancelled.cancelled, true)
  await p1
  assert.equal(maxSeen, 1)
  assert.ok(events.includes('rt-q2:cancelled'))
  assert.ok(events.includes('rt-q1:completed'))
  queue.dispose()
})

test('RouterJobRunner prefers ctx.jobs, supports cancellation, and falls back to the bounded queue', async () => {
  const specs = []
  const registry = new Map()
  const killed = []
  const jobs = {
    start(spec) {
      const id = `job-${specs.length}`
      specs.push({ id, ...spec })
      const record = { appended: [], progress: [] }
      record.hooks = spec.run({
        id,
        append: (text) => record.appended.push(text),
        updateProgress: (note) => record.progress.push(note),
      })
      registry.set(id, record)
      return id
    },
    kill(id, owner, reason) {
      killed.push({ id, owner, reason })
      registry.get(id)?.hooks.cancel(reason)
    },
  }

  const runner = new RouterJobRunner({ ctx: { get: (name) => (name === 'jobs' ? jobs : undefined) }, maxConcurrent: 1 })

  const completed = await new Promise((resolve) => {
    const snap = runner.enqueue({
      runId: 'rt-native-1',
      parentSessionId: 'sess-1',
      description: 'Native job',
      tier: 'T2',
      backend: 'codex',
      toolCall: { callId: 'call-1', rootCallId: 'call-1' },
      execute: async ({ updateProgress }) => {
        updateProgress('halfway')
        return { ok: true, output: 'native output' }
      },
      onDone: (job) => resolve(job),
    })
    assert.equal(snap.jobId, 'job-0')
    assert.equal(snap.status, 'running')
  })
  assert.equal(completed.status, 'completed')
  assert.equal(specs[0].kind, 'router-cli')
  assert.equal(specs[0].owner, 'sess-1')
  assert.deepEqual(specs[0].toolCall, { callId: 'call-1', rootCallId: 'call-1' })
  assert.ok(registry.get('job-0').appended.includes('native output'))
  assert.ok(registry.get('job-0').progress.includes('halfway'))

  const cancelled = await new Promise((resolve) => {
    runner.enqueue({
      runId: 'rt-native-2',
      parentSessionId: 'sess-1',
      description: 'Native cancel',
      tier: 'T2',
      backend: 'claude',
      execute: ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
      onDone: (job) => resolve(job),
    })
    const result = runner.cancel('rt-native-2', 'user cancel')
    assert.equal(result.cancelled, true)
  })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(killed[0].id, 'job-1')
  assert.equal(killed[0].reason, 'user cancel')

  const fallbackRunner = new RouterJobRunner({ ctx: { get: () => undefined }, maxConcurrent: 1 })
  const fallback = await new Promise((resolve) => {
    fallbackRunner.enqueue({
      runId: 'rt-fallback-1',
      parentSessionId: 'sess-2',
      description: 'Fallback job',
      tier: 'T1',
      backend: 'codex',
      execute: async () => ({ ok: true }),
      onDone: (job) => resolve(job),
    })
  })
  assert.equal(fallback.status, 'completed')
  assert.equal(fallback.jobId, undefined)

  runner.dispose()
  fallbackRunner.dispose()
})

test('classifier distinguishes local vs architectural refactors and EWMA re-ranks candidates', () => {
  const local = classifyTask({ task: 'Extract helper function in parser.js to simplify loop' })
  assert.equal(local.tier, 'T2')
  assert.ok(['high', 'medium', 'low'].includes(local.confidence))

  const multiPath = classifyTask({
    task: 'Refactor src/a.js, src/b.js, src/c.js, and src/d.js with cross-module migration plan',
  })
  assert.equal(multiPath.tier, 'T3')

  const { candidates, adjustments } = rankCandidatesWithMetrics(
    [{ key: 'dsh:a/slow' }, { key: 'dsh:a/fast' }],
    {
      'dsh:a/slow': { recentOutcomes: [false, false, true, false], ewmaLatencyMs: 60_000 },
      'dsh:a/fast': { recentOutcomes: [true, true, true, true], ewmaLatencyMs: 2_500 },
    },
    { tier: 'T1', enabled: true },
  )
  assert.equal(candidates[0].key, 'dsh:a/fast')
  assert.ok(adjustments.length >= 1)
})

test('config normalizer and Standard Schema handle local-model and CLI selection fields safely', () => {
  const base = buildBaseConfig({})
  assert.equal(base.cliSelection, 'static')
  assert.equal(base.allowLocalModels, false)
  assert.deepEqual(base.localProviders, [])

  const custom = buildBaseConfig({
    cliSelection: 'adaptive',
    allowLocalModels: true,
    localProviders: [' ollama ', 'ollama', 'lmstudio'],
  })
  assert.equal(custom.cliSelection, 'adaptive')
  assert.equal(custom.allowLocalModels, true)
  assert.deepEqual(custom.localProviders, ['ollama', 'lmstudio'])
  assert.deepEqual(sanitizeConfigInput({}, custom).localProviders, ['ollama', 'lmstudio'])

  const validated = RouterConfig['~standard'].validate({
    cliSelection: 'adaptive',
    allowLocalModels: true,
    localProviders: ['ollama'],
  })
  assert.ok(!validated.issues)
  assert.equal(validated.value.cliSelection.get(), 'adaptive')
  assert.equal(validated.value.allowLocalModels.get(), true)
  assert.deepEqual(validated.value.localProviders.get(), ['ollama'])

  assert.ok(RouterConfig['~standard'].validate({ cliSelection: 'nope' }).issues?.length > 0)
  assert.ok(RouterConfig['~standard'].validate({ localProviders: 'ollama' }).issues?.length > 0)
  assert.ok(RouterConfig['~standard'].validate({ localProviders: [''] }).issues?.length > 0)
})

test('local model helpers keep auto-detection opt-in and enumerate only local providers', () => {
  assert.equal(isLocalProviderId('ollama'), true)
  assert.equal(isLocalProviderId('lmstudio-local'), true)
  assert.equal(isLocalProviderId('openai'), false)
  assert.equal(isLocalProviderId('my-gateway', { baseURL: 'http://127.0.0.1:11434/v1' }), true)

  const catalog = {
    available: true,
    providers: new Map([
      ['ollama', { info: { id: 'ollama' }, models: new Set(['llama3.2', 'qwen2.5-coder']) }],
      ['openai', { info: { id: 'openai' }, models: new Set(['gpt-4o-mini']) }],
      ['lmstudio', { info: { id: 'lmstudio' }, models: null }],
    ]),
  }
  assert.deepEqual(listLocalProviderIds(catalog), ['ollama', 'lmstudio'])
  assert.deepEqual(listLocalProviderIds(catalog, ['openai']), ['openai'])

  const routes = resolveLocalModelRoutes(catalog, { tier: 'T1' })
  assert.ok(routes.length > 0)
  assert.ok(routes.every(route => route.provider === 'ollama'))
  assert.ok(routes.every(route => route.note.includes('Local model')))

  const explicit = resolveLocalModelRoutes(catalog, { configured: ['openai'], tier: 'T2' })
  assert.deepEqual(explicit.map(route => route.provider), ['openai'])
})

test('adaptive CLI selection appends installed CLIs while preserving explicit top-down order', () => {
  const localClis = {
    claude: { installed: true, path: '/bin/claude' },
    codex: { installed: true, path: '/bin/codex' },
    gemini: { installed: false, path: null },
    opencode: { installed: true, path: '/bin/opencode' },
    antigravity: { installed: true, path: '/bin/agy' },
  }
  const entries = [{ backend: 'claude', model: 'sonnet' }]

  const staticPick = selectCliCandidates({ entries, localClis, tier: 'T2', cliSelection: 'static' })
  assert.equal(staticPick.candidates.length, 1)
  assert.equal(staticPick.candidates[0].backend, 'claude')
  assert.equal(staticPick.notes.length, 0)

  const adaptive = selectCliCandidates({ entries, localClis, tier: 'T2', cliSelection: 'adaptive' })
  assert.equal(adaptive.candidates[0].backend, 'claude')
  assert.deepEqual(adaptive.candidates.map(c => c.backend).sort(), ['antigravity', 'claude', 'codex', 'opencode'])
  assert.ok(adaptive.notes.some(note => note.includes('auto-added')))

  const ranked = selectCliCandidates({
    entries,
    localClis,
    tier: 'T2',
    cliSelection: 'adaptive',
    routeMetrics: {
      'cli:claude:sonnet': { recentOutcomes: [false, false, false, false], ewmaLatencyMs: 90_000 },
    },
  })
  assert.equal(ranked.candidates[0].backend, 'claude', 'explicit CLI order must stay authoritative')
})

test('adaptive ecosystem ranking keeps explicit CLI order while re-ranking DSH candidates', () => {
  const candidates = [
    { kind: 'cli', backend: 'claude', model: 'sonnet', key: 'cli:claude:sonnet' },
    { kind: 'dsh', provider: 'open-design', model: 'slow', key: 'dsh:open-design/slow' },
    { kind: 'cli', backend: 'codex', key: 'cli:codex:' },
    { kind: 'dsh', provider: 'open-design', model: 'fast', key: 'dsh:open-design/fast' },
  ]
  const { candidates: ordered } = applyEcosystemPolicies(candidates, {
    tier: 'T2',
    cfg: { adaptiveRanking: true },
    routeMetrics: {
      'cli:claude:sonnet': { recentOutcomes: [false, false, false, false], ewmaLatencyMs: 90_000 },
      'dsh:open-design/slow': { recentOutcomes: [false, false, false, false], ewmaLatencyMs: 90_000 },
      'dsh:open-design/fast': { recentOutcomes: [true, true, true, true], ewmaLatencyMs: 2_000 },
    },
  })
  assert.deepEqual(ordered.filter(c => c.kind === 'cli').map(c => c.backend), ['claude', 'codex'])
  assert.equal(ordered.find(c => c.kind === 'dsh').model, 'fast')
})

test('DSH route editing helpers normalize, dedupe, and reorder chains', () => {
  assert.equal(normalizeDshRouteInput({ provider: '  ', model: 'x' }), null)
  assert.equal(normalizeDshRouteInput({ provider: 'p', model: '  ' }), null)

  const route = normalizeDshRouteInput({
    provider: ' open-design ',
    model: ' deepseek-chat ',
    reasoningEffort: ' high ',
    note: ' main ',
  })
  assert.deepEqual(route, {
    provider: 'open-design',
    model: 'deepseek-chat',
    reasoningEffort: 'high',
    note: 'main',
  })
  assert.deepEqual(normalizeDshRouteInput({ provider: 'p', model: 'm' }), { provider: 'p', model: 'm' })
  assert.deepEqual(EMPTY_DSH_ROUTE_INPUT, { provider: '', model: '', reasoningEffort: '', note: '' })

  assert.equal(hasDshRoute([route], { ...route, note: 'different note' }), true)
  assert.equal(hasDshRoute([route], { ...route, reasoningEffort: 'low' }), false)
  assert.equal(appendDshRoute([route], route).added, false)
  assert.deepEqual(appendDshRoute([route], route).list, [route])
  const appended = appendDshRoute([], route)
  assert.equal(appended.added, true)
  assert.deepEqual(appended.list, [route])

  const list = ['a', 'b', 'c']
  assert.deepEqual(moveListItem(list, 0, 2), ['b', 'c', 'a'])
  assert.deepEqual(moveListItem(list, 2, 0), ['c', 'a', 'b'])
  assert.deepEqual(moveListItem(list, 0, 9), ['b', 'c', 'a'])
  assert.deepEqual(moveListItem(list, -1, 0), ['a', 'b', 'c'])
  assert.deepEqual(moveListItem(list, 1, 1), ['a', 'b', 'c'])
  assert.deepEqual(list, ['a', 'b', 'c'], 'moveListItem must not mutate the source list')
})

test('legacy getState fallback explains a stale Host instead of surfacing HTTP 404', () => {
  const report = buildLegacyDoctorReport({
    config: { cliSelection: 'adaptive', allowLocalModels: false },
    catalog: [{ id: 'open-design', models: [{ id: 'deepseek-chat' }] }],
    subagentModelSelection: { available: true, enabled: true, allowedModels: [{ provider: 'p', model: 'm' }] },
    localClis: { claude: { installed: true } },
    costMeter: { available: true },
  })
  assert.equal(report.status, 'warn')
  assert.equal(report.degraded, true)
  const host = report.checks.find(chk => chk.id === 'host-rpc')
  assert.equal(host.status, 'warn')
  assert.ok(host.hint.includes('relaunch DSH'))
  assert.equal(report.checks.find(chk => chk.id === 'dsh-catalog').status, 'ok')
  assert.equal(report.checks.find(chk => chk.id === 'local-clis').status, 'ok')
  assert.ok(report.summary.warn >= 1)
})

test('contractVersion is stable and tracks the endpoint surface', () => {
  const version = contractVersion()
  assert.match(version, /^rpc-[0-9a-f]{8}$/)
  assert.equal(contractVersion(), version)
  const withExtra = contractVersion([...RPC_ENDPOINTS, 'futureEndpoint'])
  assert.notEqual(withExtra, version)
  assert.ok(RPC_ENDPOINTS.includes('getRunStatus'))
})

test('classifyError maps provider/CLI failures into actionable categories', () => {
  const cases = [
    ['401 Unauthorized: invalid api key', 'auth'],
    ['429 rate limit exceeded', 'rate_limit'],
    ['CLI "codex" timed out after 300000ms', 'timeout'],
    ['socket hang up (ECONNRESET)', 'network'],
    ['prompt is too long for the context window', 'context_overflow'],
    ['model deepseek-x not found', 'model_unavailable'],
    ['aborted by caller', 'cancelled'],
    ['invalid argument: --nope', 'invalid_request'],
    ['something odd happened', 'unknown'],
  ]
  for (const [message, category] of cases) {
    assert.equal(classifyError(message).category, category, message)
  }
  assert.equal(classifyError('401 Unauthorized').cooldown, false)
  assert.equal(classifyError('401 Unauthorized').escalate, false)
  assert.equal(classifyError('429 rate limit').cooldown, true)
  assert.equal(classifyError('429 rate limit').escalate, true)
  assert.equal(shouldEscalateAfter([{ category: 'auth', escalate: false }]), false)
  assert.equal(shouldEscalateAfter([{ category: 'auth', escalate: false }, { category: 'network', escalate: true }]), true)
  assert.equal(shouldEscalateAfter([]), true)
})

test('getState reports the RPC contract and getRunStatus mirrors ledger/job state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-contract-'))
  try {
    const provided = new Map()
    const registered = new Map()
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'open-design' }],
        listModels: async () => [{ id: 'deepseek-chat' }],
      } : undefined,
      provide(key, val) { provided.set(key, val) },
      tools: { register(def) { registered.set(def.name, def) }, get(n) { return registered.get(n) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    const ledgerFile = join(dir, 'state.json')
    const seeded = new RouterStore({ filePath: ledgerFile })
    seeded.upsertRun({
      runId: 'rt-status-1',
      tier: 'T2',
      backend: 'codex',
      routeKey: 'cli:codex',
      sessionId: 'thread-1',
      status: 'running',
      startedAt: Date.now() - 2000,
    })

    apply(fakeCtx, { ledgerFile, preferBackend: 'dsh' })
    const rpc = provided.get('dsh-agent-router')
    const state = await rpc.getState()
    assert.equal(state.contract.version, contractVersion())
    assert.deepEqual(state.contract.endpoints, [...RPC_ENDPOINTS])
    assert.equal(state.recentRuns[0].runId, 'rt-status-1')

    const runStatus = await rpc.getRunStatus({ runId: 'rt-status-1' })
    assert.equal(runStatus.runId, 'rt-status-1')
    assert.equal(runStatus.sessionId, 'thread-1')
    assert.equal(typeof runStatus.elapsedMs, 'number')

    const statusRes = await registered.get('router_status').execute({ action: 'run_status', run_id: 'rt-status-1' })
    assert.equal(statusRes.runId, 'rt-status-1')
    assert.equal(statusRes.sessionId, 'thread-1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildDoctorReport surfaces catalog, subagent, CLI, local-model, and queue diagnostics', async () => {  const ctx = {
    get: (name) => name === 'llm'
      ? {
          listProviders: () => [{ id: 'ollama' }],
          listModels: async () => [{ id: 'llama3.2' }],
        }
      : undefined,
  }
  const store = { filePath: '/tmp/router-doctor-state.json', stats: () => ({ total: 2 }), activeCooldowns: () => [] }
  const queue = { listActive: () => [] }

  const enabled = await buildDoctorReport({
    ctx,
    cfg: buildBaseConfig({ allowLocalModels: true, cliSelection: 'adaptive' }),
    store,
    queue,
  })
  const ids = enabled.checks.map(check => check.id)
  assert.ok(ids.includes('dsh-catalog'))
  assert.ok(ids.includes('subagent-model-selection'))
  assert.ok(ids.includes('local-clis'))
  assert.ok(ids.includes('local-models'))
  assert.ok(ids.includes('ledger'))
  assert.equal(enabled.checks.find(check => check.id === 'local-models').status, 'ok')
  assert.equal(enabled.checks.find(check => check.id === 'cli-selection').status, 'ok')
  assert.ok(enabled.summary.ok >= 1)
  assert.equal(typeof enabled.ok, 'boolean')

  const disabled = await buildDoctorReport({ ctx, cfg: buildBaseConfig({}), store, queue })
  const localCheck = disabled.checks.find(check => check.id === 'local-models')
  assert.equal(localCheck.status, 'ok')
  assert.ok(localCheck.message.includes('disabled'))
})

test('capability policy demotes known-insufficient routes but keeps unknown ones', () => {
  assert.equal(lookupCapabilities('gemini', 'gemini-4-hydrogen-high').vision, true)
  assert.equal(lookupCapabilities('deepseek', 'deepseek-reasoner').vision, false)
  assert.equal(lookupCapabilities('mystery', 'brand-new-model').known, false)

  const vision = inferTaskRequirements('Inspect this screenshot and describe the UI')
  assert.equal(vision.needsVision, true)

  const routes = [
    { kind: 'dsh', provider: 'deepseek', model: 'deepseek-reasoner', key: 'dsh:deepseek/deepseek-reasoner' },
    { kind: 'dsh', provider: 'gemini', model: 'gemini-4-hydrogen-high', key: 'dsh:gemini/gemini-4-hydrogen-high' },
    { kind: 'dsh', provider: 'mystery', model: 'brand-new-model', key: 'dsh:mystery/brand-new-model' },
  ]
  const ordered = applyCapabilityPolicy(routes, vision)
  assert.deepEqual(ordered.candidates.map(c => c.key), [
    'dsh:gemini/gemini-4-hydrogen-high',
    'dsh:mystery/brand-new-model',
    'dsh:deepseek/deepseek-reasoner',
  ])
  assert.ok(ordered.notes.some(note => note.includes('no vision support')))

  const longTask = inferTaskRequirements('Summarize the entire repo; whole repo context')
  const longOrdered = applyCapabilityPolicy(routes, { ...longTask, estimatedTokens: 300_000 })
  assert.equal(longOrdered.candidates.at(-1).key, 'dsh:deepseek/deepseek-reasoner')
})

test('routing evaluation and session pruning aggregate the ledger reproducibly', () => {
  const now = Date.now()
  const runs = [
    { runId: 'a', tier: 'T1', backend: 'dsh', status: 'completed', durationMs: 1000, sessionId: 's1', updatedAt: now },
    { runId: 'b', tier: 'T1', backend: 'cli', status: 'failed', durationMs: 3000, escalatedFrom: 'T1', sessionId: 's2', updatedAt: now - 10 },
    { runId: 'c', tier: 'T4', backend: 'cli', status: 'completed', durationMs: 5000, sessionId: 's2', updatedAt: now - 5, quality: { rating: 4 } },
    { runId: 'd', tier: 'T2', backend: 'dsh', status: 'running' },
  ]
  const report = buildEvalReport(runs)
  assert.equal(report.total, 4)
  assert.equal(report.succeeded, 2)
  assert.equal(report.failed, 1)
  assert.equal(report.successRate, 0.5)
  assert.equal(report.escalationRate, 0.25)
  assert.equal(report.byTier.T1.total, 2)
  assert.equal(report.byBackend.cli.total, 2)
  assert.equal(report.avgRating, 4)
  assert.ok(evalReportToCsv(report).includes('overall,all,4'))

  const sessions = listSessions(runs)
  assert.deepEqual(sessions.map(s => s.sessionId).sort(), ['s1', 's2'])
  const pruned = pruneSessions(runs, { keep: 1, now })
  assert.deepEqual(pruned.removed.map(r => r.runId), ['b', 'c'])
  assert.ok(pruned.kept.some(r => r.runId === 'd'), 'runs without a session must be retained')
})

test('guardrails redact credentials and contain filesystem paths', () => {
  const text = 'Authorization: Bearer abcdef123456 api_key=sk-live-1234567890 ghp_abcdefgh1234'
  const redacted = redactText(text)
  assert.ok(!redacted.includes('sk-live-1234567890'))
  assert.ok(!redacted.includes('ghp_abcdefgh1234'))
  assert.ok(redacted.includes('[redacted]'))
  assert.deepEqual(redactSecrets({ error: 'token=secretvalue123', nested: ['sk-abcdefgh12'] }).error, 'token=[redacted]')

  const root = mkdtempSync(join(tmpdir(), 'dsh-router-guard-'))
  try {
    assert.equal(isPathWithin(root, join(root, 'child', 'file.txt')), true)
    assert.equal(isPathWithin(root, join(root, '..', 'outside.txt')), false)
    assert.equal(assertPathWithin(root, join(root, 'ok.txt')), join(root, 'ok.txt'))
    assert.throws(() => assertPathWithin(root, join(root, '..', 'escape.txt')), /outside the allowed root/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('worktree lock is exclusive, releasable, and recovers from stale owners', () => {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-router-lock-'))
  try {
    const first = acquireWorktreeLock(repo)
    assert.equal(first.acquired, true)
    const second = acquireWorktreeLock(repo)
    assert.equal(second.acquired, false)
    assert.equal(second.reason, 'held')
    first.release()
    const third = acquireWorktreeLock(repo)
    assert.equal(third.acquired, true)
    third.release()

    writeFileSync(worktreeLockPath(repo), JSON.stringify({ pid: 999_999_999, at: Date.now() - 10 * 60_000 }), 'utf8')
    assert.equal(isStaleLock(worktreeLockPath(repo), { ttlMs: 60_000 }), true)
    const recovered = acquireWorktreeLock(repo, { ttlMs: 60_000 })
    assert.equal(recovered.acquired, true)
    releaseWorktreeLock(repo)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('ledger feedback and session pruning RPC actions persist quality data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-feedback-'))
  try {
    const store = new RouterStore({ filePath: join(dir, 'state.json') })
    store.upsertRun({ runId: 'rt-q', tier: 'T2', backend: 'codex', status: 'completed', sessionId: 'sess-q' })
    const updated = store.addFeedback('rt-q', { rating: 5, comment: 'good' })
    assert.equal(updated.quality.rating, 5)
    assert.equal(store.addFeedback('missing', { rating: 1 }), null)
    assert.equal(store.replaceRuns([]), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('config migration stamps versions, preserves unknown keys, and rejects future schemas', () => {
  const legacy = migrateConfig({ preferBackend: 'cli', futureField: true })
  assert.equal(legacy.configVersion, CONFIG_VERSION)
  assert.equal(legacy.migratedFrom, 'legacy')
  assert.equal(legacy.futureField, true)
  assert.equal(migrateConfig({ configVersion: CONFIG_VERSION }).migratedFrom, undefined)

  const base = buildBaseConfig({})
  assert.equal(base.configVersion, CONFIG_VERSION)
  assert.equal(sanitizeConfigInput({ configVersion: 999, preferBackend: 'auto' }, base).configVersion, CONFIG_VERSION)

  const valid = RouterConfig['~standard'].validate({})
  assert.ok(!valid.issues)
  const future = RouterConfig['~standard'].validate({ configVersion: CONFIG_VERSION + 1 })
  assert.ok(Array.isArray(future.issues) && future.issues.length > 0)
})

test('config presets only adjust global policy and round-trip through export/import', () => {
  assert.deepEqual([...PRESET_NAMES], ['safe', 'cost', 'quality'])
  const base = buildBaseConfig({})
  const tiersBefore = JSON.stringify(base.tiers)

  const cost = buildPresetConfig(base, 'cost')
  assert.equal(cost.preferBackend, 'cli')
  assert.equal(cost.cliSelection, 'adaptive')
  assert.equal(cost.allowLocalModels, true)
  assert.equal(JSON.stringify(cost.tiers), tiersBefore, 'presets must not rewrite tier routes')
  assert.throws(() => buildPresetConfig(base, 'nope'), /Unknown preset/)

  const payload = buildExportPayload(cost)
  assert.equal(payload.format, 'dsh-agent-router/config')
  assert.equal(payload.configVersion, CONFIG_VERSION)
  const imported = parseImportPayload(payload)
  assert.equal(imported.preferBackend, 'cli')
  assert.throws(() => parseImportPayload('not-a-config'), /config object/)
})

test('market index and locale metadata include Japanese', () => {
  const index = buildMarketIndex()
  assert.equal(index.plugins[0].title.ja, 'マルチエージェント難易度ルーター')
  assert.ok(index.plugins[0].description.ja)
})

test('exportConfig and exportMetrics RPC endpoints return portable, reproducible output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-export-'))
  try {
    const ledgerFile = join(dir, 'state.json')
    const seeded = new RouterStore({ filePath: ledgerFile })
    seeded.upsertRun({ runId: 'rt-m1', tier: 'T1', backend: 'dsh', status: 'completed', durationMs: 120 })

    const provided = new Map()
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (name) => name === 'llm' ? {
        listProviders: () => [{ id: 'fixture-provider' }],
        listModels: async () => [{ id: 'fixture-model' }],
      } : undefined,
      provide(key, value) { provided.set(key, value) },
      tools: { register() {}, get() {} },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(ctx, { ledgerFile })
    const rpc = provided.get('dsh-agent-router')

    const exported = await rpc.exportConfig()
    assert.equal(exported.format, 'dsh-agent-router/config')
    assert.equal(exported.config.configVersion, CONFIG_VERSION)

    const csv = await rpc.exportMetrics({ format: 'csv' })
    assert.equal(csv.format, 'csv')
    assert.ok(csv.csv.startsWith('scope,key,total'))
    const json = await rpc.exportMetrics({ format: 'json' })
    assert.equal(json.report.total, 1)
    assert.equal(json.report.succeeded, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('default tier presets keep the four-tier behavior and dynamic escalation', () => {
  const base = buildBaseConfig({})
  assert.equal(base.configVersion, CONFIG_VERSION)
  assert.equal(base.tierLayout, 'default')
  assert.deepEqual(Object.keys(base.tiers), ['T1', 'T2', 'T3', 'T4'])
  assert.equal(base.tiers.T1.name, '轻量检索')
  assert.equal(base.tiers.T1.minScore, 0)
  assert.equal(base.tiers.T1.maxScore, 1.5)
  assert.equal(base.tiers.T3.maxScore, null)
  assert.equal(base.tiers.T4.role, 'review')
  assert.equal(tierBand('T1', base.tiers), 'light')
  assert.equal(tierBand('T2', base.tiers), 'standard')
  assert.equal(tierBand('T3', base.tiers), 'heavy')
  assert.equal(tierBand('T4', base.tiers), 'review')
  assert.equal(nextEscalationTier('T1', base.tiers), 'T2')
  assert.equal(nextEscalationTier('T2', base.tiers), 'T3')
  assert.equal(nextEscalationTier('T3', base.tiers), null)
  assert.equal(nextEscalationTier('T4', base.tiers), null)
})

test('custom tiers drive classification, review fallback, and escalation', () => {
  const cfg = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      T1: { name: '快速', role: 'normal', minScore: 0, maxScore: 2.5, dsh: [], cli: [] },
      T3: {
        name: '深度',
        role: 'normal',
        minScore: 2.5,
        maxScore: null,
        dsh: [{ provider: 'fixture', model: 'deep' }],
        cli: [{ backend: 'claude' }],
      },
      T4: { name: '审查', role: 'review', dsh: [], cli: [] },
    },
  })
  assert.deepEqual(Object.keys(cfg.tiers).sort(), ['T1', 'T3', 'T4'])
  assert.equal(cfg.tiers.T1.name, '快速')

  const quick = classifyTask({ task: 'Search and summarize all markdown files in docs/', tiers: cfg.tiers })
  assert.equal(quick.tier, 'T1')
  assert.equal(quick.tierName, '快速')

  const deep = classifyTask({
    task: 'Refactor the cross-module concurrency architecture and fix the race condition deadlock',
    tiers: cfg.tiers,
  })
  assert.equal(deep.tier, 'T3')

  const forced = classifyTask({ task: 'x', tier: '深度', tiers: cfg.tiers })
  assert.equal(forced.tier, 'T3')
  assert.equal(forced.source, 'explicit')
  assert.equal(resolveTierRef('深度', cfg.tiers), 'T3')
  assert.equal(resolveTierRef('missing', cfg.tiers), null)

  const review = classifyTask({ task: 'Review the diff for security issues', tiers: cfg.tiers })
  assert.equal(review.tier, 'T4')

  assert.equal(nextEscalationTier('T1', cfg.tiers), 'T3')
  assert.equal(nextEscalationTier('T3', cfg.tiers), null)
  assert.equal(nextNormalTier('T1', cfg.tiers), 'T3')

  const noReview = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      T1: { name: '轻量', role: 'normal', minScore: 0, maxScore: 2 },
      T2: { name: '标准', role: 'normal', minScore: 2, maxScore: null },
    },
  })
  const reviewFallback = classifyTask({ task: 'Review the diff for security issues', tiers: noReview.tiers })
  assert.equal(reviewFallback.tier, 'T2')
})

test('config v1 tiers migrate to configurable entries without losing overrides', () => {
  const migrated = migrateConfig({
    configVersion: 1,
    tiers: {
      T1: { preferBackend: 'cli', label: '自定义轻量', cli: [{ backend: 'gemini' }] },
      T4: { cli: [{ backend: 'claude' }] },
    },
    futureField: { keep: true },
  })
  assert.equal(migrated.configVersion, CONFIG_VERSION)
  assert.equal(migrated.migratedFrom, 1)
  assert.equal(migrated.tierLayout, 'default')
  assert.equal(migrated.tiers.T1.name, '自定义轻量')
  assert.equal(migrated.tiers.T1.preferBackend, 'cli')
  assert.equal(migrated.tiers.T1.minScore, 0)
  assert.equal(migrated.tiers.T1.maxScore, 1.5)
  assert.equal(migrated.tiers.T4.role, 'review')
  assert.deepEqual(migrated.futureField, { keep: true })

  const cfg = buildBaseConfig(migrated)
  assert.equal(cfg.tiers.T1.cli[0].backend, 'gemini')
  assert.ok(cfg.tiers.T2.dsh.length > 0)
})

test('custom tier layout is authoritative and removed tiers stay removed', () => {
  const cfg = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      T1: { name: '快速', role: 'normal', minScore: 0, maxScore: 2 },
      T3: { name: '深度', role: 'normal', minScore: 2, maxScore: null },
    },
  })
  assert.deepEqual(Object.keys(cfg.tiers).sort(), ['T1', 'T3'])
  const sanitized = sanitizeConfigInput({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: cfg.tiers,
  }, cfg)
  assert.deepEqual(Object.keys(sanitized.tiers).sort(), ['T1', 'T3'])
})

test('tier normalization repairs duplicate names, overlaps, and bad escalation targets', () => {
  const duplicate = RouterConfig['~standard'].validate({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      a: { name: '同名', role: 'normal', minScore: 0, maxScore: 2 },
      b: { name: '同名', role: 'normal', minScore: 2, maxScore: 4 },
    },
  })
  assert.ok(!duplicate.issues, 'duplicate names are repaired instead of rejected')
  const dupTiers = duplicate.value.tiers.get()
  assert.equal(dupTiers.a.name, '同名')
  assert.equal(dupTiers.b.name, '同名（b）')

  const overlap = RouterConfig['~standard'].validate({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      a: { name: 'A', role: 'normal', minScore: 0, maxScore: 3 },
      b: { name: 'B', role: 'normal', minScore: 2, maxScore: 4 },
    },
  })
  assert.ok(!overlap.issues, 'overlapping ranges are repaired instead of rejected')
  const overlapTiers = overlap.value.tiers.get()
  assert.equal(overlapTiers.a.maxScore, 3)
  assert.equal(overlapTiers.b.minScore, 3)
  assert.equal(overlapTiers.b.maxScore, 4)

  const repaired = normalizeTierEntries({
    a: { name: 'A', role: 'normal', minScore: 0, maxScore: 3 },
    b: { name: 'B', role: 'normal', minScore: 2, maxScore: 4 },
  }, { authoritative: true })
  assert.deepEqual(repaired.issues, [])
  assert.ok(repaired.warnings.some(warning => warning.includes('重叠')))

  const noNormal = RouterConfig['~standard'].validate({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: { r: { name: '审查', role: 'review' } },
  })
  assert.ok(noNormal.issues?.some(issue => issue.message.includes('普通')))

  const badEscalation = RouterConfig['~standard'].validate({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: { a: { name: 'A', role: 'normal', minScore: 0, maxScore: 2, escalateTo: 'missing' } },
  })
  assert.ok(!badEscalation.issues, 'a bad escalation target is repaired instead of rejected')
  assert.equal(badEscalation.value.tiers.get().a.escalateTo, null)

  const gap = RouterConfig['~standard'].validate({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      a: { name: 'A', role: 'normal', minScore: 0, maxScore: 1 },
      b: { name: 'B', role: 'normal', minScore: 2, maxScore: 3 },
    },
  })
  assert.ok(!gap.issues, 'non-contiguous ranges are allowed')
})

test('sanitizeConfigInput falls back to the base tiers for invalid input', () => {
  const base = buildBaseConfig({})
  const out = sanitizeConfigInput({ tierLayout: 'custom', tiers: 'nope' }, base)
  assert.equal(out.tierLayout, 'default')
  assert.deepEqual(Object.keys(out.tiers), ['T1', 'T2', 'T3', 'T4'])
  assert.equal(sanitizeConfigInput({ tiers: null }, base).tiers.T1.name, '轻量检索')
  assert.deepEqual(validateTierEntries(base.tiers), [])
})

test('tier layout presets expose compact and fast templates and preserve matching routes', () => {
  assert.deepEqual(TIER_LAYOUT_PRESETS.compact.tiers.map(tier => tier.id), ['T1', 'T2', 'T4'])
  assert.equal(TIER_LAYOUT_PRESETS.compact.tiers[1].maxScore, null)
  assert.deepEqual(TIER_LAYOUT_PRESETS.fast.tiers.map(tier => tier.id), ['T1', 'T3'])

  const base = buildBaseConfig({})
  const compact = applyTierLayoutPreset(base.tiers, 'compact')
  assert.deepEqual(Object.keys(compact).sort(), ['T1', 'T2', 'T4'])
  assert.deepEqual(compact.T1.dsh, base.tiers.T1.dsh)
  assert.equal(compact.T1.escalateTo, 'T2')
  assert.equal(compact.T2.escalateTo, null)
  assert.equal(compact.T4.role, 'review')
  assert.equal(compact.T4.escalateTo, null)

  const fast = applyTierLayoutPreset(base.tiers, 'fast')
  assert.deepEqual(Object.keys(fast).sort(), ['T1', 'T3'])
  assert.equal(fast.T1.maxScore, 2.5)
  assert.equal(fast.T3.minScore, 2.5)
  assert.equal(fast.T1.escalateTo, 'T3')

  const normalized = normalizeTierEntries(compact, { authoritative: true, baseTiers: base.tiers })
  assert.deepEqual(normalized.issues, [])
})

test('tier range repair narrows an unbounded tier instead of leaving the overlap', () => {
  const repaired = normalizeTierEntries({
    quick: { name: '快速', role: 'normal', minScore: 0, maxScore: null },
    deep: { name: '深度', role: 'normal', minScore: 2, maxScore: 4 },
    audit: { name: '审查', role: 'review' },
  }, { authoritative: true })
  assert.equal(repaired.tiers.quick.maxScore, 2)
  assert.equal(repaired.tiers.deep.minScore, 2)
  assert.equal(repaired.tiers.deep.maxScore, 4)
  assert.ok(repaired.warnings.some(issue => issue.includes('重叠')))
  assert.deepEqual(repaired.issues, [])
  assert.deepEqual(validateTierEntries(repaired.tiers), [])

  // Equal lower bounds need a one-point boundary so both tiers stay valid.
  const sameStart = normalizeTierEntries({
    a: { name: 'A', role: 'normal', minScore: 1, maxScore: null },
    b: { name: 'B', role: 'normal', minScore: 1, maxScore: 3 },
  }, { authoritative: true })
  assert.equal(sameStart.tiers.a.maxScore, 2)
  assert.equal(sameStart.tiers.b.minScore, 2)
  assert.equal(sameStart.tiers.b.maxScore, 3)
  assert.deepEqual(validateTierEntries(sameStart.tiers), [])

  // Already-disjoint ranges stay untouched.
  const disjoint = normalizeTierEntries({
    a: { name: 'A', role: 'normal', minScore: 0, maxScore: 2 },
    b: { name: 'B', role: 'normal', minScore: 2, maxScore: 4 },
  }, { authoritative: true })
  assert.deepEqual(disjoint.issues, [])
  assert.equal(disjoint.tiers.a.maxScore, 2)
  assert.equal(disjoint.tiers.b.minScore, 2)
})

test('hand-edited or hand-imported overlapping ranges are repaired for profile use', () => {
  const payload = {
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      quick: { name: '快速', role: 'normal', minScore: 0, maxScore: null, dsh: [], cli: [] },
      deep: { name: '深度', role: 'normal', minScore: 2, maxScore: 4, dsh: [], cli: [] },
    },
  }

  // Profile YAML / legacy state.json are normalized without asking the user.
  const base = buildBaseConfig({})
  for (const repaired of [buildBaseConfig(payload), sanitizeConfigInput(payload, base)]) {
    assert.equal(repaired.tiers.quick.maxScore, 2)
    assert.equal(repaired.tiers.deep.minScore, 2)
    assert.equal(repaired.tiers.deep.maxScore, 4)
    assert.deepEqual(validateTierEntries(repaired.tiers), [])
  }

  // A pasted import is repaired the same way as a hand-edited profile instead
  // of being rejected because normalization changed something.
  const imported = RouterConfig['~standard'].validate(payload)
  assert.ok(!imported.issues)
  assert.equal(imported.value.tiers.get().quick.maxScore, 2)
  assert.equal(imported.value.tiers.get().deep.minScore, 2)
})

test('review intent selects a review tier deterministically regardless of key order', () => {
  const reviewA = { name: '审查甲', role: 'review', dsh: [], cli: [] }
  const reviewB = { name: '审查乙', role: 'review', dsh: [], cli: [] }
  const normal = { name: '快速', role: 'normal', minScore: 0, maxScore: null, dsh: [], cli: [] }
  const task = 'Review the diff for security issues'

  const secondFirst = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: { T1: { ...normal }, R2: { ...reviewB }, R1: { ...reviewA } },
  })
  const firstFirst = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: { T1: { ...normal }, R1: { ...reviewA }, R2: { ...reviewB } },
  })

  assert.equal(classifyTask({ task, tiers: secondFirst.tiers }).tier, 'R1')
  assert.equal(classifyTask({ task, tiers: firstFirst.tiers }).tier, 'R1')
})

test('v1 migration is stable across repeated startup migrations', () => {
  const v1 = {
    configVersion: 1,
    preferBackend: 'cli',
    tiers: {
      T1: { label: '旧轻量', dsh: [{ provider: 'fixture', model: 'fast' }], cli: [] },
    },
  }
  const first = buildBaseConfig(v1)
  const second = buildBaseConfig(v1)
  const again = buildBaseConfig(migrateConfig(v1))

  assert.equal(first.configVersion, CONFIG_VERSION)
  assert.equal(first.preferBackend, 'cli')
  assert.equal(first.tiers.T1.name, '旧轻量')
  assert.deepEqual(first.tiers.T1.dsh, [{ provider: 'fixture', model: 'fast' }])
  assert.equal(first.tiers.T4.role, 'review')
  assert.deepEqual(second, first)
  assert.deepEqual(again.tiers, first.tiers)
})

test('explicit null maxScore means unbounded while an omitted maxScore inherits', () => {
  const custom = normalizeTierEntries({
    quick: { name: '快速', role: 'normal', minScore: 0, maxScore: 2 },
    deep: { name: '深度', role: 'normal', minScore: 2, maxScore: null },
  }, { authoritative: true })
  assert.equal(custom.tiers.deep.maxScore, null)
  assert.deepEqual(validateTierEntries(custom.tiers), [])

  // Default ids carry a skeleton bound; an explicit null must clear it.
  const cleared = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      T1: { name: '快速', role: 'normal', minScore: 0, maxScore: 2 },
      T2: { name: '标准', role: 'normal', minScore: 2, maxScore: null },
      T4: { name: '审查', role: 'review' },
    },
  })
  assert.equal(cleared.tiers.T2.maxScore, null)

  // Omitted (v1-style) maxScore still inherits the built-in bound.
  const inherited = normalizeTierEntries({ T1: { name: '快速' } }, { authoritative: false })
  assert.equal(inherited.tiers.T1.maxScore, 1.5)

  // The compact preset's top tier is really unbounded after normalization.
  const base = buildBaseConfig({})
  const compact = normalizeTierEntries(
    applyTierLayoutPreset(base.tiers, 'compact'),
    { authoritative: true, baseTiers: base.tiers },
  )
  assert.equal(compact.tiers.T2.maxScore, null)
  assert.deepEqual(compact.issues, [])
})

test('tierBand treats a single normal tier as balanced instead of light', () => {
  const one = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      all: { name: '全部', role: 'normal', minScore: 0, maxScore: null, dsh: [], cli: [] },
      check: { name: '审查', role: 'review', dsh: [], cli: [] },
    },
  }).tiers
  assert.equal(tierBand('all', one), 'standard')
  assert.equal(tierKeyForScoring('all', one), 'T2')
  assert.equal(tierBand('check', one), 'review')

  const two = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      T1: { name: '快速', role: 'normal', minScore: 0, maxScore: 2, dsh: [], cli: [] },
      T3: { name: '深度', role: 'normal', minScore: 2, maxScore: null, dsh: [], cli: [] },
    },
  }).tiers
  assert.equal(tierBand('T1', two), 'light')
  assert.equal(tierBand('T3', two), 'heavy')
})

test('explicit review-tier classification reports a review score instead of the key index', () => {
  const base = buildBaseConfig({})
  const forced = classifyTask({ task: 'x', tier: 'T4', tiers: base.tiers })
  assert.equal(forced.tier, 'T4')
  assert.equal(forced.score, 4)
})

test('permission mode follows the tier actually executed during escalation', () => {
  const tiers = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: {
      fast: { name: '快速', role: 'normal', minScore: 0, maxScore: 2, dsh: [], cli: [] },
      audit: { name: '审查', role: 'review', dsh: [], cli: [] },
    },
  }).tiers
  assert.equal(permissionModeForTier('fast', tiers), 'workspace-write')
  assert.equal(permissionModeForTier('audit', tiers), 'read-only')
  assert.equal(permissionModeForTier('audit', tiers, 'auto'), 'auto')
})

test('router_plan honors an explicit null escalation target', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-escalation-'))
  try {
    const registered = new Map()
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: () => undefined,
      provide() {},
      tools: { register(def) { registered.set(def.name, def) }, get(name) { return registered.get(name) } },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(fakeCtx, {
      ledgerFile: join(dir, 'state.json'),
      configVersion: CONFIG_VERSION,
      tierLayout: 'custom',
      tiers: {
        fast: { name: '快速', role: 'normal', minScore: 0, maxScore: 2, escalateTo: null, dsh: [], cli: [] },
        deep: { name: '深度', role: 'normal', minScore: 2, maxScore: null, escalateTo: null, dsh: [], cli: [] },
        check: { name: '审查', role: 'review', dsh: [], cli: [] },
      },
    })
    const fakeAgent = {
      id: 'lead-escalation',
      cwd: dir,
      session: {
        header: { cwd: dir },
        requestHeader: () => ({ config: { provider: 'fixture', model: 'fixture-model' } }),
        snapshotEvents: () => [],
      },
    }
    const plan = await registered.get('router_plan').execute(
      { task: 'anything', tier: 'deep' },
      { agent: fakeAgent, signal: new AbortController().signal },
    )
    assert.equal(plan.classification.tier, 'deep')
    assert.equal(plan.escalationTier, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('testPlan RPC classifies against the active custom tier map', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-testplan-'))
  try {
    const provided = new Map()
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: () => undefined,
      provide(key, value) { provided.set(key, value) },
      tools: { register() {}, get() {} },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(fakeCtx, {
      ledgerFile: join(dir, 'state.json'),
      configVersion: CONFIG_VERSION,
      tierLayout: 'custom',
      tiers: {
        quick: { name: '快速', role: 'normal', minScore: 0, maxScore: 2, dsh: [], cli: [] },
        deep: { name: '深度', role: 'normal', minScore: 2, maxScore: null, dsh: [], cli: [] },
        check: { name: '审查', role: 'review', dsh: [], cli: [] },
      },
    })
    const rpc = provided.get('dsh-agent-router')
    const quick = await rpc.testPlan({ task: 'Search and summarize the docs folder' })
    assert.equal(quick.classification.tier, 'quick')
    assert.equal(quick.policyLabel, '快速')

    const review = await rpc.testPlan({ task: 'Review the diff for security issues' })
    assert.equal(review.classification.tier, 'check')
    assert.equal(review.policyLabel, '审查')

    // Tier names are resolved through the active map, not the default ids.
    const forced = await rpc.testPlan({ task: 'x', tier: '深度' })
    assert.equal(forced.classification.tier, 'deep')
    assert.equal(forced.policyLabel, '深度')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tier entries keep unknown fields across normalization and preset switches', () => {
  const normalized = normalizeTierEntries({
    T1: {
      name: '快速',
      label: '旧名',
      role: 'normal',
      minScore: 0,
      maxScore: 2,
      futureFlag: true,
      futureUi: { collapsed: true },
    },
    T3: { name: '深度', role: 'normal', minScore: 2, maxScore: null },
    T4: { name: '审查', role: 'review' },
  }, { authoritative: true })

  assert.equal(normalized.tiers.T1.futureFlag, true)
  assert.deepEqual(normalized.tiers.T1.futureUi, { collapsed: true })
  assert.equal(normalized.tiers.T1.label, undefined)
  assert.equal(normalized.tiers.T1.name, '快速')

  const rebuilt = buildBaseConfig({
    configVersion: CONFIG_VERSION,
    tierLayout: 'custom',
    tiers: normalized.tiers,
  })
  assert.equal(rebuilt.tiers.T1.futureFlag, true)

  const preset = applyTierLayoutPreset(normalized.tiers, 'compact')
  assert.equal(preset.T1.futureFlag, true, 'preset switch keeps extras for the same tier id')
  assert.equal(preset.T1.futureUi.collapsed, true)
})

test('review intent yields to mutating action verbs', () => {
  const reviewOnly = classifyTask({ task: 'Review the git diff for security issues' })
  assert.equal(reviewOnly.domain, 'review')
  assert.equal(reviewOnly.tier, 'T4')

  const fixAfterReview = classifyTask({ task: 'Fix the bug found in the review' })
  assert.notEqual(fixAfterReview.domain, 'review')
  assert.notEqual(fixAfterReview.tier, 'T4')

  const reviewAndRefactor = classifyTask({ task: 'Review and refactor the router module' })
  assert.equal(reviewAndRefactor.domain, 'code')

  const zhFix = classifyTask({ task: '审计并修复安全漏洞' })
  assert.equal(zhFix.domain, 'code')

  const zhReview = classifyTask({ task: '请评审这段代码' })
  assert.equal(zhReview.domain, 'review')

  // Negated mutations do not cancel review intent.
  const negated = classifyTask({ task: 'Review the diff, do not modify anything' })
  assert.equal(negated.domain, 'review')
})

test('nextTopRange gives a normal tier a valid range after the highest tier', () => {
  const bounded = {
    T1: { name: 'A', role: 'normal', minScore: 0, maxScore: 2 },
    T2: { name: 'B', role: 'normal', minScore: 2, maxScore: 5 },
    R: { name: '审查', role: 'review' },
  }
  assert.deepEqual(nextTopRange(bounded), { minScore: 5, lastId: 'T2', narrowLastTo: null })

  const unbounded = { T1: { name: 'A', role: 'normal', minScore: 0, maxScore: null } }
  assert.deepEqual(nextTopRange(unbounded), { minScore: 1, lastId: 'T1', narrowLastTo: 1 })

  const reviewOnly = { R: { name: '审查', role: 'review' } }
  assert.deepEqual(nextTopRange(reviewOnly), { minScore: 0, lastId: null, narrowLastTo: null })

  // The tier being converted is excluded, so its own old range is not reused.
  const converting = {
    T1: { name: 'A', role: 'normal', minScore: 0, maxScore: null },
    T4: { name: '审查', role: 'review' },
  }
  assert.deepEqual(nextTopRange(converting, 'T4'), { minScore: 1, lastId: 'T1', narrowLastTo: 1 })
})

test('saveConfig accepts a repairable tier map and reports warnings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-save-warnings-'))
  try {
    const provided = new Map()
    const fakeCtx = {
      logger: { info() {}, warn() {} },
      get: () => undefined,
      provide(key, value) { provided.set(key, value) },
      tools: { register() {}, get() {} },
      systemPrompt: { section() {} },
      agents: { get: () => undefined },
      subagents: {},
    }
    apply(fakeCtx, { ledgerFile: join(dir, 'state.json') })
    const rpc = provided.get('dsh-agent-router')

    const res = await rpc.saveConfig({
      config: {
        configVersion: CONFIG_VERSION,
        tierLayout: 'custom',
        tiers: {
          quick: { name: '快速', role: 'normal', minScore: 0, maxScore: null, dsh: [], cli: [] },
          deep: { name: '深度', role: 'normal', minScore: 2, maxScore: 4, dsh: [], cli: [] },
          check: { name: '审查', role: 'review', dsh: [], cli: [] },
        },
      },
    })
    assert.equal(res.ok, true)
    assert.ok(Array.isArray(res.warnings) && res.warnings.some(warning => warning.includes('重叠')))
    assert.equal(res.config.tiers.quick.maxScore, 2)
    assert.equal(res.config.tiers.deep.minScore, 2)
    assert.equal(res.config.tiers.deep.maxScore, 4)

    const rejected = await rpc.saveConfig({
      config: {
        configVersion: CONFIG_VERSION,
        tierLayout: 'custom',
        tiers: { check: { name: '审查', role: 'review', dsh: [], cli: [] } },
      },
    }).then(() => null, (err) => err)
    assert.ok(rejected instanceof Error)
    assert.match(rejected.message, /普通/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

