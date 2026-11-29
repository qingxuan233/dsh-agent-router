/**
 * Tool registrations for router_plan / router_dispatch / router_continue /
 * router_status.
 * @module dsh-agent-router/lib/router/tools
 */

import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { classifyTask, nextEscalationTier } from '../classifier.js'
import { discoverCliModels, executeCliAgent, probeLocalClis } from '../cli-runners.js'
import { CONFIG_LIMITS } from '../config-limits.js'
import { classifyError, shouldEscalateAfter } from '../error-classify.js'
import { assertPathWithin, redactSecrets } from '../guardrails.js'
import { applyCapabilityPolicy, inferTaskRequirements } from '../model-capabilities.js'
import { listSessions, pruneSessions } from '../sessions.js'
import { resolveTierRef, sortTierEntries, tierBand } from '../tier-presets.js'
import { acquireWorktreeLock } from '../worktree-lock.js'
import { readContextPressure, readCostMeterSnapshot } from '../integrations.js'
import { describeTierToolPolicy } from '../tool-policies.js'
import { summarizeUsage, usageToCsv } from './usage.js'
import {
  cleanupIsolatedWorktree,
  createIsolatedWorktree,
  getRepoRoot,
  inspectWorktreeDiff,
  mergeIsolatedWorktree,
  readWorktreePatch,
} from '../worktree.js'
import { buildCandidates } from './candidates.js'
import { readSubagentModelSelectionStatus } from './catalog.js'
import { buildDoctorReport } from './doctor.js'
import { applyEcosystemPolicies } from './policy.js'
import { ToolArgumentError, callerCwd, describeThrown, toLosslessJson, validateToolArguments } from './util.js'

export const PLAN_TOOL = 'router_plan'
export const DISPATCH_TOOL = 'router_dispatch'
export const CONTINUE_TOOL = 'router_continue'
export const STATUS_TOOL = 'router_status'

/** Retry the same CLI candidate at most this many times for transient errors. */
const MAX_CLI_RETRIES = 2

const PLAN_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['task'],
  properties: {
    task: { type: 'string', description: 'Task description to classify and plan routing for.' },
    tier: { type: 'string', description: 'Optional explicit tier id or name (defaults: T1-T4). Use router_status config to list configured tiers.' },
    domain: { type: 'string', enum: ['general', 'code', 'research', 'review'], description: 'Optional task domain.' },
    prefer_backend: { type: 'string', enum: ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity'], description: 'Optional preferred execution backend.' },
  },
}

const DISPATCH_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'prompt'],
  properties: {
    description: { type: 'string', description: 'Short 3-8 word label for this task.' },
    prompt: { type: 'string', description: 'Complete self-contained task prompt.' },
    tier: { type: 'string', description: 'Tier id or name (defaults: T1-T4). Omit for automatic classification.' },
    domain: { type: 'string', enum: ['general', 'code', 'research', 'review'], description: 'Optional domain hint.' },
    backend: { type: 'string', enum: ['auto', 'dsh', 'cli', 'claude', 'codex', 'gemini', 'opencode', 'antigravity'], description: 'Backend preference (default: auto).' },
    cwd: { type: 'string', description: 'Working directory (defaults to caller workspace).' },
    use_worktree: { type: 'boolean', description: 'Isolate CLI edits in a dedicated Git worktree branch (default: false).' },
    permission_mode: { type: 'string', enum: ['read-only', 'workspace-write', 'auto'], description: 'Execution permission level for CLI agents (default: workspace-write).' },
    auto_escalate: { type: 'boolean', description: 'Escalate to the next difficulty tier if all candidates in the initial tier fail (default: true).' },
    background: { type: 'boolean', description: 'Run external CLI dispatches asynchronously in the background queue and wake the parent on completion (default: false or config.defaultBackground).' },
    timeout_ms: { type: 'integer', minimum: CONFIG_LIMITS.defaultTimeoutMs.min, maximum: CONFIG_LIMITS.defaultTimeoutMs.max, description: 'CLI timeout in milliseconds (default: 300000).' },
  },
}

const CONTINUE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['run_id', 'message'],
  properties: {
    run_id: { type: 'string', description: 'The runId returned by router_dispatch (or a DSH subagent name/id).' },
    message: { type: 'string', description: 'Follow-up instruction or steering message.' },
    timeout_ms: { type: 'integer', minimum: CONFIG_LIMITS.defaultTimeoutMs.min, maximum: CONFIG_LIMITS.defaultTimeoutMs.max, description: 'Timeout for CLI continuation.' },
  },
}

const STATUS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['overview', 'runs', 'active_jobs', 'run_status', 'config', 'doctor', 'clear_cooldowns', 'cancel_run', 'rate_run', 'sessions', 'prune_sessions', 'inspect_worktree_diff', 'merge_worktree', 'cleanup_worktree', 'prune_worktrees', 'usage'],
      description: 'Status action (default: overview).',
    },
    format: { type: 'string', enum: ['json', 'csv'], description: 'Output format for action "usage" (default: json).' },
    run_id: { type: 'string', description: 'Run id for worktree/cancel actions, or route key for clear_cooldowns.' },
    quality: { type: 'integer', minimum: 1, maximum: 5, description: 'Quality rating (1-5) for rate_run.' },
    comment: { type: 'string', description: 'Optional feedback comment for rate_run.' },
    keep: { type: 'integer', minimum: 1, maximum: 500, description: 'Number of recent sessions to keep for prune_sessions (default: 50).' },
    max_age_ms: { type: 'integer', minimum: 0, description: 'Drop sessions older than this age in milliseconds for prune_sessions.' },
    delete_branch: { type: 'boolean', description: 'Also delete the worktree branch on cleanup_worktree / prune_worktrees (default: false).' },
    strategy: { type: 'string', enum: ['squash', 'ff-only', 'merge'], description: 'Git merge strategy for merge_worktree (default: squash).' },
    commit_message: { type: 'string', description: 'Optional commit message for merge_worktree.' },
    cleanup: { type: 'boolean', description: 'Automatically remove worktree and branch after merge_worktree (default: true).' },
    max_bytes: { type: 'integer', minimum: 1024, maximum: 524288, description: 'Maximum diff bytes for inspect_worktree_diff (default: 32768).' },
    limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Number of recent runs to return (default: 15).' },
  },
}

function tierLabelOf(tiers, id) {
  const entry = tiers?.[id]
  return entry?.name || entry?.label || id
}

/**
 * Resolve the CLI permission level for the tier that is actually executed.
 * An explicit caller override wins; otherwise review tiers run read-only, so
 * escalating into a review tier cannot silently gain write access.
 * @param {string} tier
 * @param {Record<string, any>} tiers
 * @param {string} [explicit]
 */
export function permissionModeForTier(tier, tiers, explicit) {
  if (explicit) return explicit
  return tiers?.[tier]?.role === 'review' ? 'read-only' : 'workspace-write'
}

function resolveToolTier(ref, tiers, toolName) {
  if (ref === undefined || ref === null || String(ref).trim() === '') return undefined
  const id = resolveTierRef(ref, tiers)
  if (!id) {
    const available = sortTierEntries(tiers)
      .map(([tierId]) => `${tierId} (${tierLabelOf(tiers, tierId)})`)
      .join(', ')
    throw new ToolArgumentError(toolName, [{
      path: 'tier',
      message: `unknown tier "${ref}"; available tiers: ${available || 'none'}`,
    }])
  }
  return id
}

/**
 * @param {{
 *   ctx: any,
 *   store: import('../ledger.js').RouterStore,
 *   queue: import('../job-runner.js').RouterJobRunner,
 *   currentConfig: () => Record<string, any>,
 *   getConfigSource: () => string,
 *   notifyParentAgent: (caller: any, text: string, source?: { kind: string, [key: string]: any }) => void,
 *   activeWriteDirs: Map<string, number>,
 * }} runtime
 */
export function registerRouterTools(runtime) {
  const {
    ctx,
    store,
    queue,
    currentConfig,
    getConfigSource,
    notifyParentAgent,
    activeWriteDirs,
  } = runtime

  const continueDshChild = async (caller, childTarget, text, signal) => {
    const root = ctx.subagents.rootOf(caller)
    const rows = await ctx.subagents.listDescendants(root.id, signal)
    const row = rows.find(r => (r.path ?? r.id) === childTarget || r.id === childTarget)
    const targetId = row ? row.id : await ctx.subagents.resolveName(caller, childTarget, signal)
    const liveBefore = ctx.agents.get(targetId) !== undefined
    const messageId = await ctx.subagents.sendMessage(
      caller,
      targetId,
      [{ type: 'text', text }],
      { signal: signal || AbortSignal.timeout(120_000) },
    )
    const child = ctx.agents.get(targetId)
    if (child !== undefined) {
      const parked = [...(child.inbox?.nextTurn || []), ...(child.inbox?.nextStep || [])]
        .find(m => m.id === messageId)
      if (parked !== undefined) {
        if (child.status === 'running') child.steer(parked)
        else child.followup(parked)
      }
    }
    return { targetId, resumed: !liveBefore, messageId: String(messageId || targetId) }
  }

  // Worktrees are always created under the OS temp root; reject ledger paths
  // that try to escape it before running destructive git commands.
  const worktreeBase = join(tmpdir(), 'dsh-router-worktrees')
  const requireWorktree = (run) => {
    if (!run?.worktree) throw new Error(`No worktree recorded for run "${run?.runId || ''}"`)
    assertPathWithin(worktreeBase, run.worktree.worktreePath, 'worktree path')
    return run.worktree
  }

  // 1. router_plan
  ctx.tools.register({
    name: PLAN_TOOL,
    description:
      'Analyze task difficulty against the configured tiers (defaults: T1 Light, T2 Standard, T3 Hard, T4 Review) and preview the ranked candidate chain across DSH native models and local CLIs (claude, codex, gemini, opencode, antigravity) without executing anything.',
    parameters: PLAN_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['classification', 'policyLabel', 'candidates'],
        properties: {
          classification: { type: 'object' },
          policyLabel: { type: 'string' },
          candidates: { type: 'array' },
        },
      },
      render: (_args, val) => [{
        type: 'text',
        text: [
          `Tier: ${val.classification.tier} (${val.classification.tierName || val.policyLabel}) | Domain: ${val.classification.domain} | Reasons: ${val.classification.reasons.join('; ')}`,
          `Confidence: ${val.classification.confidence}${typeof val.classification.confidenceScore === 'number' ? ` (${val.classification.confidenceScore})` : ''} | Score: ${val.classification.score}${val.classification.promoted ? ` | promoted from ${val.classification.tierBeforePromotion} by low confidence` : ''}`,
          ...(val.classification.signals?.length
            ? [`Signals: ${val.classification.signals.map(signal => `${signal.id}${signal.delta >= 0 ? '+' : ''}${signal.delta}`).join(', ')}`]
            : []),
          'Candidates:',
          ...val.candidates.map((c, i) => `  ${i + 1}. [${c.kind}] ${c.key}${c.note ? ` — ${c.note}` : ''}`),
          ...(val.blockedDshRoutes?.length ? [`Filtered DSH routes: ${val.blockedDshRoutes.map(b => `${b.route} (${b.reason})`).join('; ')}`] : []),
          ...(val.cooled?.length ? [`Cooled routes: ${val.cooled.map(c => `${c.key} (${Math.ceil(c.remainingMs / 1000)}s)`).join('; ')}`] : []),
          ...(val.ecosystemNotes?.length ? [`Ecosystem hints: ${val.ecosystemNotes.join(' | ')}`] : []),
          val.escalationTier
            ? `Escalation target on failure: ${val.escalationTier}${val.escalationTierName ? ` (${val.escalationTierName})` : ''}`
            : 'Escalation target: none (top tier)',
        ].join('\n'),
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      validateToolArguments(PLAN_TOOL, PLAN_PARAMETERS, args)
      const caller = exec.agent
      if (!caller) throw new Error(`${PLAN_TOOL} requires a calling agent`)
      const cfg = currentConfig()
      const requestedTier = resolveToolTier(args.tier, cfg.tiers, PLAN_TOOL)
      const classification = classifyTask({ task: args.task, tier: requestedTier, domain: args.domain, tiers: cfg.tiers })
      const [plan, costSnap, contextSnap] = await Promise.all([
        buildCandidates({
          ctx,
          caller,
          tier: classification.tier,
          preferBackend: args.prefer_backend || cfg.preferBackend,
          policies: cfg.tiers,
          store,
          cfg,
        }),
        readCostMeterSnapshot(ctx),
        readContextPressure(caller, ctx),
      ])
      const adjusted = applyEcosystemPolicies(plan.candidates, {
        tier: classification.tier,
        band: tierBand(classification.tier, cfg.tiers),
        costSnap,
        contextSnap,
        cfg,
        routeMetrics: store.getRouteMetrics(),
        rotationOffset: store.rotationOffset(classification.tier),
      })
      const requirements = inferTaskRequirements(args.task)
      const capability = applyCapabilityPolicy(adjusted.candidates, requirements)
      const policy = cfg.tiers[classification.tier]
      const escalationTier = nextEscalationTier(classification.tier, cfg.tiers)
      return toLosslessJson({
        classification,
        policyLabel: policy?.name || policy?.label || classification.tier,
        toolPolicy: describeTierToolPolicy(ctx, policy),
        escalationTier,
        escalationTierName: escalationTier ? tierLabelOf(cfg.tiers, escalationTier) : null,
        allCooled: plan.allCooled,
        subagentModelSelectionEnabled: plan.subagentModelSelectionEnabled,
        parentFallbackUsed: plan.parentFallbackUsed,
        cliSelection: plan.cliSelection,
        localModelsEnabled: plan.localModelsEnabled,
        localModelRoutes: plan.localModelRoutes.map(r => `${r.provider}/${r.model}`),
        requirements,
        candidates: capability.candidates.map(c => ({
          kind: c.kind,
          key: c.key,
          ...(c.provider !== undefined ? { provider: c.provider } : {}),
          ...(c.model !== undefined ? { model: c.model } : {}),
          ...(c.backend !== undefined ? { backend: c.backend } : {}),
          ...((c.reasoningEffort || c.effort) !== undefined ? { effort: c.reasoningEffort || c.effort } : {}),
          ...(c.note !== undefined ? { note: c.note } : {}),
        })),
        cooled: plan.cooled.map(c => ({ key: c.key, remainingMs: c.cooldownRemainingMs, reason: c.cooldownReason })),
        blockedDshRoutes: plan.blockedDshRoutes,
        ecosystemNotes: [
          ...adjusted.notes,
          ...capability.notes,
          ...plan.selectionNotes,
          ...(plan.parentFallbackUsed && !plan.subagentModelSelectionEnabled
            ? ['subagent-model-selection is disabled; enable subagent-model-selection-settings in DSH to allow native subagents to switch across tier models']
            : []),
        ],
        costMeter: costSnap,
        contextPressure: contextSnap,
      })
    },
  })

  // 2. router_dispatch
  ctx.tools.register({
    name: DISPATCH_TOOL,
    description:
      'Route and execute a task across DSH subagents or local agent CLIs (claude, codex, gemini, opencode, antigravity) based on the configured difficulty tiers (defaults: T1 Light, T2 Standard, T3 Hard, T4 Review). Supports health-aware failover, optional failure escalation to a higher tier, session persistence for follow-ups, and optional Git worktree isolation.',
    parameters: DISPATCH_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['ok', 'mode'],
        properties: {
          ok: { type: 'boolean' },
          mode: { type: 'string' },
        },
      },
      render: (_args, val) => {
        if (val.mode === 'dsh-subagent') {
          return [{
            type: 'text',
            text: `[${val.runId}] Dispatched DSH subagent "${val.childName}" on ${val.route} (tier ${val.tier}). Result will arrive via completion notice.`,
          }]
        }
        if (val.mode === 'cli-async') {
          return [{
            type: 'text',
            text: `[${val.runId}] Queued async CLI dispatch on tier ${val.tier} (status=${val.status}). Use router_status or wait for completion notice.`,
          }]
        }
        const header = `[${val.runId}] ${val.ok ? 'Completed' : 'Failed'} via ${val.backend}${val.model ? ` (${val.model})` : ''} [tier ${val.tier}, ${val.durationMs}ms]`
          + (val.escalatedFrom ? ` [escalated from ${val.escalatedFrom}]` : '')
          + (val.sessionId ? ` session=${val.sessionId}` : '')
        const wt = val.worktreeDiff ? `\nWorktree branch: ${val.worktreeDiff.branch} (dirty=${val.worktreeDiff.dirty})\n${val.worktreeDiff.diffStat || val.worktreeDiff.statusShort}` : ''
        const body = val.ok ? val.output : `Error: ${val.error}`
        return [{ type: 'text', text: `${header}${wt}\n\n${body}` }]
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      kind: 'run',
      title: `Route ${args.tier ? `${args.tier} ` : ''}${args.backend && args.backend !== 'auto' ? `(${args.backend}) ` : ''}task: ${args.description || 'dispatch'}`,
    }),
    presentResult: (_args, val) => ({
      card: 'generic',
      kind: 'run',
      title: val?.mode === 'dsh-subagent'
        ? `Dispatched ${val.childName} (${val.route})`
        : val?.mode === 'cli-async'
          ? `Queued async ${val.runId} (${val.tier})`
          : `${val?.ok ? 'Completed' : 'Failed'} ${val?.backend || 'router'} (${val?.tier || '?'})`,
    }),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      validateToolArguments(DISPATCH_TOOL, DISPATCH_PARAMETERS, args)
      const caller = exec.agent
      if (!caller) throw new Error(`${DISPATCH_TOOL} requires a calling agent`)

      const runId = `rt-${randomUUID().slice(0, 8)}`
      // Lease for this dispatch attempt: asynchronous updates and late
      // completions are ignored once a continuation rotates the attempt.
      const attemptId = randomUUID()
      const baseCwd = args.cwd ? resolve(callerCwd(caller), args.cwd) : callerCwd(caller)
      const cfg = currentConfig()
      const requestedTier = resolveToolTier(args.tier, cfg.tiers, DISPATCH_TOOL)
      const classification = classifyTask({
        task: `${args.description}\n${args.prompt}`,
        tier: requestedTier,
        domain: args.domain,
        tiers: cfg.tiers,
      })
      const requirements = inferTaskRequirements(`${args.description}\n${args.prompt}`)
      const preferBackend = args.backend || cfg.preferBackend
      const allowEscalate = args.auto_escalate ?? cfg.autoEscalate
      const timeoutMs = args.timeout_ms ?? cfg.defaultTimeoutMs
      const explicitPermissionMode = args.permission_mode
      const wantBackground = args.background ?? cfg.defaultBackground

      const [costSnap, contextSnap] = await Promise.all([
        readCostMeterSnapshot(ctx),
        readContextPressure(caller, ctx),
      ])

      const tryTier = async (tierName, escalatedFrom = null, { signal = exec.signal, onProgress } = {}) => {
        const permissionMode = permissionModeForTier(tierName, cfg.tiers, explicitPermissionMode)
        const toolPolicy = describeTierToolPolicy(ctx, cfg.tiers?.[tierName])
        const plan = await buildCandidates({
          ctx,
          caller,
          tier: tierName,
          preferBackend,
          policies: cfg.tiers,
          store,
          cfg,
        })
        if (plan.candidates.length === 0) {
          return { ok: false, error: `No healthy or configured candidates available for tier ${tierName} (backend=${preferBackend})` }
        }
        const adjusted = applyEcosystemPolicies(plan.candidates, {
          tier: tierName,
          band: tierBand(tierName, cfg.tiers),
          costSnap,
          contextSnap,
          cfg,
          routeMetrics: store.getRouteMetrics(),
          rotationOffset: store.rotationOffset(tierName),
        })
        const capability = applyCapabilityPolicy(adjusted.candidates, requirements)

        const attempts = []
        for (const candidate of capability.candidates) {
          if (candidate.kind === 'dsh') {
            try {
              const llm = ctx.get?.('llm')
              if (llm && typeof llm.resolveCallConfig === 'function') {
                await llm.resolveCallConfig({
                  provider: candidate.provider,
                  model: candidate.model,
                  ...(candidate.reasoningEffort ? { reasoningEffort: candidate.reasoningEffort } : {}),
                }, signal)
              }
              const maxDepth = typeof ctx.subagents?.resolveMaxDepth === 'function'
                ? ctx.subagents.resolveMaxDepth()
                : undefined
              const started = await ctx.subagents.startActivation({
                provider: 'spawn',
                label: args.description,
                cwd: baseCwd,
                prompt: [{ type: 'text', text: escalatedFrom
                  ? `[Escalated from ${escalatedFrom} due to prior failure]\n\n${args.prompt}`
                  : args.prompt }],
                parent: caller,
                agentOptions: {
                  provider: candidate.provider,
                  model: candidate.model,
                  ...(candidate.reasoningEffort ? { reasoningEffort: candidate.reasoningEffort } : {}),
                },
                ...(maxDepth !== undefined ? { maxDepth } : {}),
                signal,
                delivery: 'parent',
              })
              started.result?.catch?.(() => {})
              store.upsertRun({
                runId,
                description: args.description,
                tier: tierName,
                domain: classification.domain,
                backend: 'dsh',
                routeKey: candidate.key,
                route: `${candidate.provider}/${candidate.model}`,
                model: candidate.model,
                cwd: baseCwd,
                startedAt: Date.now(),
                ...(started.childId ? { childId: started.childId } : {}),
                childName: started.name,
                status: 'dispatched',
                escalatedFrom,
                attempts,
                attemptId,
              })
              return {
                ok: true,
                mode: 'dsh-subagent',
                runId,
                tier: tierName,
                domain: classification.domain,
                backend: 'dsh',
                route: `${candidate.provider}/${candidate.model}`,
                childName: started.name,
                ...(started.childId ? { childId: started.childId } : {}),
                escalatedFrom,
                toolPolicy,
              }
            } catch (err) {
              const msg = redactSecrets(describeThrown(err))
              const errorClass = classifyError(err)
              if (errorClass.cooldown) store.recordFailure(candidate.key, msg)
              attempts.push({
                key: candidate.key,
                error: msg,
                category: errorClass.category,
                retryable: errorClass.retryable,
                escalate: errorClass.escalate,
                hint: errorClass.userHint,
              })
              if (errorClass.category === 'cancelled') {
                return { ok: false, cancelled: true, attempts, error: msg }
              }
              continue
            }          }

          // External CLI candidate (with automatic Git worktree protection if another write task is active in baseCwd)
          let wt = null
          let runCwd = baseCwd
          let autoIsolatedWorktree = false
          const isWriteMode = permissionMode !== 'read-only'
          const activeCount = activeWriteDirs.get(baseCwd) ?? 0
          let wantWorktree = args.use_worktree === true
          if (!wantWorktree && isWriteMode && activeCount > 0) {
            const repoRoot = await getRepoRoot(baseCwd)
            if (repoRoot) {
              wantWorktree = true
              autoIsolatedWorktree = true
            }
          }
          if (wantWorktree) {
            try {
              wt = await createIsolatedWorktree({ cwd: baseCwd, runId })
              runCwd = wt.effectiveCwd || wt.worktreePath
            } catch (wtErr) {
              return { ok: false, error: describeThrown(wtErr) }
            }
          }

          const effectivePrompt = escalatedFrom
            ? `[Escalated from ${escalatedFrom} after earlier failure; please verify assumptions carefully]\n\n${args.prompt}`
            : args.prompt

          if (isWriteMode && !wt) activeWriteDirs.set(baseCwd, activeCount + 1)
          let res
          const sandboxArgs = cfg.cliSandboxArgs?.[candidate.backend]?.[process.platform] || []
          try {
            let retries = 0
            for (;;) {
              onProgress?.(retries === 0
                ? `Running ${candidate.backend}${candidate.model ? ` (${candidate.model})` : ''}…`
                : `Retrying ${candidate.backend} (${retries}/${MAX_CLI_RETRIES})…`)
              res = await executeCliAgent({
                backend: candidate.backend,
                prompt: effectivePrompt,
                cwd: runCwd,
                model: candidate.model,
                effort: candidate.effort,
                permissionMode,
                timeoutMs,
                signal,
                ...(sandboxArgs.length > 0 ? { sandboxArgs } : {}),
                onProgress: (ev) => onProgress?.(ev.text),
              })
              if (res.ok) break
              const failure = classifyError(res)
              // Same-error retry discipline: only transient categories, never
              // timeouts (they already consumed the full budget), max 2 retries.
              if (!failure.retryable || failure.category === 'timeout' || signal?.aborted || retries >= MAX_CLI_RETRIES) break
              retries += 1
              await new Promise(resolve => setTimeout(resolve, retries === 1 ? 250 : 750))
            }
          } finally {
            if (isWriteMode && !wt) {
              const cur = activeWriteDirs.get(baseCwd) ?? 1
              if (cur <= 1) activeWriteDirs.delete(baseCwd)
              else activeWriteDirs.set(baseCwd, cur - 1)
            }
          }

          if (res.ok) {
            store.recordSuccess(candidate.key)
            store.recordRouteMetric(candidate.key, {
              ok: true,
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
            })
            let worktreeDiff = wt ? await inspectWorktreeDiff(wt) : null
            let persistedWt = wt
            // Auto-clean unused worktree when no edits or commits were produced
            if (wt && worktreeDiff && !worktreeDiff.error && !worktreeDiff.dirty && !worktreeDiff.aheadCount) {
              await cleanupIsolatedWorktree({ ...wt, deleteBranch: true }).catch(() => {})
              worktreeDiff = { ...worktreeDiff, cleaned: true }
              persistedWt = null
            }
            const safeText = typeof res.text === 'string' ? res.text : ''
            store.upsertRun({
              runId,
              description: args.description,
              tier: tierName,
              domain: classification.domain,
              backend: candidate.backend,
              routeKey: candidate.key,
              model: res.resolvedModel || candidate.model || null,
              cwd: baseCwd,
              worktree: persistedWt,
              ...(persistedWt === null && wt ? { worktreeCleaned: true } : {}),
              sessionId: res.sessionId ?? null,
              status: 'completed',
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
              usage: res.usage ?? null,
              escalatedFrom,
              summary: redactSecrets(safeText.slice(0, 500)),
              attemptId,
            })
            return {
              ok: true,
              mode: 'cli',
              runId,
              tier: tierName,
              domain: classification.domain,
              backend: candidate.backend,
              model: res.resolvedModel || candidate.model || null,
              requestedModel: res.requestedModel || null,
              sessionId: res.sessionId ?? null,
              durationMs: res.durationMs,
              costUsd: res.costUsd ?? null,
              usage: res.usage ?? null,
              worktreeDiff,
              ...(autoIsolatedWorktree ? { autoIsolatedWorktree: true } : {}),
              escalatedFrom,
              toolPolicy,
              output: safeText,
            }
          }

          // Candidate failed: classify before deciding cooldown/escalation.
          const failureClass = classifyError(res)
          const failureText = redactSecrets(failureClass.message || 'CLI execution failed')
          if (failureClass.cooldown) store.recordFailure(candidate.key, failureText)
          store.recordRouteMetric(candidate.key, { ok: false, durationMs: res.durationMs })
          attempts.push({
            key: candidate.key,
            error: failureText,
            category: failureClass.category,
            retryable: failureClass.retryable,
            escalate: failureClass.escalate,
            hint: failureClass.userHint,
          })
          if (wt) {
            const diff = await inspectWorktreeDiff(wt)
            if (!diff.dirty && !diff.aheadCount) {
              await cleanupIsolatedWorktree({ ...wt, deleteBranch: true })
            }
          }
          if (failureClass.category === 'cancelled') {
            return { ok: false, cancelled: true, attempts, error: failureText }
          }
        }

        return {
          ok: false,
          attempts,
          error: attempts.map(a => `${a.key}: ${a.error}`).join(' | '),
          escalate: shouldEscalateAfter(attempts),
          userHints: [...new Set(attempts.map(a => a.hint).filter(Boolean))],
        }
      }

      const runFullAttempt = async ({ signal, onProgress } = {}) => {
        let outcome = await tryTier(classification.tier, null, { signal, onProgress })
        if (!outcome.ok && !outcome.cancelled && allowEscalate && !signal?.aborted) {
          if (outcome.escalate === false) {
            // Auth / invalid-argument / cancellation failures will not improve in a
            // higher tier, so keep the run at the original tier and surface hints.
            outcome.escalationSkipped = true
          } else {
            const escTier = nextEscalationTier(classification.tier, cfg.tiers)
            if (escTier) {
              outcome = await tryTier(escTier, classification.tier, { signal, onProgress })
            }
          }
        }
        return outcome
      }

      if (wantBackground) {
        const peekPlan = await buildCandidates({
          ctx,
          caller,
          tier: classification.tier,
          preferBackend,
          policies: cfg.tiers,
          store,
          cfg,
        })
        const firstCand = peekPlan.candidates[0]
        if (!firstCand || firstCand.kind !== 'dsh') {
          store.upsertRun({
            runId,
            description: args.description,
            tier: classification.tier,
            domain: classification.domain,
            backend: firstCand?.backend || preferBackend,
            model: firstCand?.model || null,
            cwd: baseCwd,
            status: 'queued',
            startedAt: Date.now(),
            attemptId,
          })
          const jobSnap = queue.enqueue({
            runId,
            parentSessionId: caller.session?.id || caller.id,
            description: args.description,
            tier: classification.tier,
            backend: firstCand?.backend || preferBackend,
            ...(exec.callId ? { toolCall: { callId: exec.callId, rootCallId: exec.callId } } : {}),
            execute: ({ signal, updateProgress }) => runFullAttempt({ signal, onProgress: updateProgress }),
            onUpdate: (job) => {
              store.upsertRunIfCurrent({
                runId,
                status: job.status,
                progress: job.progress,
              }, attemptId)
            },
            onDone: (job, outcome) => {
              const current = store.findRun(runId)
              // A continuation (or newer attempt) owns the run now; drop the
              // late result instead of notifying the parent with stale data.
              if (current?.attemptId && current.attemptId !== attemptId) return
              if (!outcome?.ok && job.status !== 'completed') {
                store.upsertRunIfCurrent({
                  runId,
                  status: job.status === 'cancelled' ? 'cancelled' : 'failed',
                  error: outcome?.error || job.progress || 'async execution failed',
                  durationMs: job.elapsedMs,
                }, attemptId)
              }
              const summaryText = outcome?.ok
                ? (outcome.mode === 'dsh-subagent'
                    ? `[dsh-agent-router] Background run ${runId} handed off to DSH subagent "${outcome.childName}".`
                    : `[dsh-agent-router] Background CLI run ${runId} (${outcome.backend}${outcome.model ? '/' + outcome.model : ''}, ${outcome.tier}, ${outcome.durationMs}ms) completed.${outcome.worktreeDiff ? `\nWorktree branch: ${outcome.worktreeDiff.branch} (dirty=${outcome.worktreeDiff.dirty}, ahead=${outcome.worktreeDiff.aheadCount ?? 0})` : ''}\n\n${String(outcome.output || '').slice(0, 4000)}`)
                : `[dsh-agent-router] Background CLI run ${runId} (${classification.tier}) ${job.status}: ${outcome?.error || job.progress || 'unknown error'}`
              notifyParentAgent(
                caller,
                summaryText,
                exec.callId ? { kind: 'tool', callId: exec.callId } : undefined,
              )
            },
          })
          return toLosslessJson({
            ok: true,
            mode: 'cli-async',
            runId,
            tier: classification.tier,
            domain: classification.domain,
            backend: firstCand?.backend || preferBackend,
            status: jobSnap.status,
            progress: jobSnap.progress,
          })
        }
      }

      let outcome = await runFullAttempt({ signal: exec.signal })

      if (!outcome.ok) {
        store.upsertRun({
          runId,
          description: args.description,
          tier: classification.tier,
          domain: classification.domain,
          backend: preferBackend,
          cwd: baseCwd,
          status: 'failed',
          error: outcome.error || 'routing failed',
          attemptId,
        })
        return toLosslessJson({
          ok: false,
          mode: 'cli',
          runId,
          tier: classification.tier,
          backend: preferBackend,
          durationMs: 0,
          error: outcome.error || 'routing failed',
          cancelled: outcome.cancelled === true,
          escalationSkipped: outcome.escalationSkipped === true,
          attempts: outcome.attempts || [],
          userHints: outcome.userHints || [],
        })
      }

      return toLosslessJson(outcome)
    },
  })

  // 3. router_continue
  ctx.tools.register({
    name: CONTINUE_TOOL,
    description:
      'Continue an existing routed session (DSH subagent or local CLI claude/codex/gemini/opencode/antigravity) using its recorded run_id or subagent name, preserving conversation thread and workspace/worktree.',
    parameters: CONTINUE_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['ok', 'mode', 'runId'],
        properties: {
          ok: { type: 'boolean' },
          mode: { type: 'string' },
          runId: { type: 'string' },
        },
      },
      render: (_args, val) => [{
        type: 'text',
        text: val.mode === 'dsh-subagent'
          ? `[${val.runId}] Continuation delivered to DSH subagent ${val.target} (resumed=${val.resumed}).`
          : `[${val.runId}] Continued ${val.backend} (${val.durationMs}ms)\n\n${val.ok ? val.output : `Error: ${val.error}`}`,
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      validateToolArguments(CONTINUE_TOOL, CONTINUE_PARAMETERS, args)
      const caller = exec.agent
      if (!caller) throw new Error(`${CONTINUE_TOOL} requires a calling agent`)

      const run = store.findRun(args.run_id)
      if (!run || run.backend === 'dsh') {
        const target = run?.childId || run?.childName || args.run_id
        const res = await continueDshChild(caller, target, args.message, exec.signal)
        if (run) {
          const attemptId = store.rotateAttempt(run.runId)
          store.upsertRunIfCurrent({ runId: run.runId, childId: res.targetId, status: 'dispatched' }, attemptId)
        }
        return toLosslessJson({
          ok: true,
          mode: 'dsh-subagent',
          runId: run?.runId || args.run_id,
          target,
          resumed: res.resumed,
          messageId: res.messageId,
        })
      }

      if (!run.sessionId) {
        throw new Error(`Run "${run.runId}" (${run.backend}) has no recorded sessionId and cannot be resumed`)
      }

      const workCwd = run.worktree?.effectiveCwd || run.worktree?.worktreePath || run.cwd || callerCwd(caller)
      // This continuation supersedes any in-flight background attempt: rotate
      // the lease so late queue updates cannot overwrite the continuation.
      const attemptId = store.rotateAttempt(run.runId)
      const continueCfg = currentConfig()
      const sandboxArgs = continueCfg.cliSandboxArgs?.[run.backend]?.[process.platform] || []
      const res = await executeCliAgent({
        backend: run.backend,
        prompt: args.message,
        cwd: workCwd,
        model: run.model || undefined,
        resumeSessionId: run.sessionId,
        timeoutMs: args.timeout_ms ?? continueCfg.defaultTimeoutMs,
        signal: exec.signal,
        ...(sandboxArgs.length > 0 ? { sandboxArgs } : {}),
      })

      const worktreeDiff = run.worktree ? await inspectWorktreeDiff(run.worktree) : null
      const safeText = typeof res.text === 'string' ? res.text : ''
      if (run.routeKey) {
        store.recordRouteMetric(run.routeKey, {
          ok: res.ok,
          durationMs: res.durationMs,
          costUsd: res.costUsd ?? null,
        })
      }
      const applied = store.upsertRunIfCurrent({
        runId: run.runId,
        sessionId: res.sessionId || run.sessionId,
        status: res.ok ? 'completed' : 'failed',
        durationMs: (run.durationMs || 0) + (res.durationMs || 0),
        error: res.ok ? null : (res.error || 'CLI continuation failed'),
        summary: res.ok ? redactSecrets(safeText.slice(0, 500)) : (run.summary ?? null),
      }, attemptId)

      return toLosslessJson({
        ok: res.ok,
        mode: 'cli',
        runId: run.runId,
        backend: run.backend,
        sessionId: res.sessionId || run.sessionId,
        durationMs: res.durationMs || 0,
        worktreeDiff,
        output: safeText,
        error: res.error ?? null,
        ...(applied.stale ? { stale: true } : {}),
      })
    },
  })

  // 4. router_status
  ctx.tools.register({
    name: STATUS_TOOL,
    description:
      'Inspect router health, config, runs, and active background CLI jobs; run environment diagnostics with action "doctor"; inspect/merge/cleanup Worktree diffs; or cancel runs.',
    parameters: STATUS_PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        required: ['action'],
        properties: { action: { type: 'string' } },
      },
      render: (_args, val) => [{ type: 'text', text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      validateToolArguments(STATUS_TOOL, STATUS_PARAMETERS, args)
      const action = args.action || 'overview'
      if (action === 'config') {
        return toLosslessJson({
          action,
          configSource: getConfigSource(),
          config: currentConfig(),
        })
      }
      if (action === 'active_jobs') {
        return toLosslessJson({ action, jobs: queue.listActive() })
      }
      if (action === 'run_status') {
        if (!args.run_id) throw new Error('run_status requires run_id')
        const run = store.findRun(args.run_id)
        const job = queue.get(args.run_id)
        return toLosslessJson({
          action,
          runId: run?.runId || args.run_id,
          status: job?.status || run?.status || 'unknown',
          progress: job?.progress || run?.progress || null,
          elapsedMs: job?.elapsedMs ?? null,
          tier: job?.tier || run?.tier || null,
          backend: job?.backend || run?.backend || null,
          routeKey: run?.routeKey || null,
          sessionId: run?.sessionId || null,
          attempts: Array.isArray(run?.attempts) ? run.attempts : [],
        })
      }
      if (action === 'doctor') {
        const report = await buildDoctorReport({ ctx, cfg: currentConfig(), store, queue })
        return toLosslessJson({ action, ...report })
      }
      if (action === 'cancel_run') {
        if (!args.run_id) throw new Error('cancel_run requires run_id')
        const res = queue.cancel(args.run_id, 'cancelled via router_status')
        if (res.cancelled) {
          store.upsertRun({ runId: args.run_id, status: 'cancelled', progress: 'cancelled via router_status' })
        }
        return toLosslessJson({ action, runId: args.run_id, ...res })
      }
      if (action === 'usage') {
        const summary = summarizeUsage(store.listRuns(store.maxRuns))
        if (args.format === 'csv') {
          return toLosslessJson({ action, format: 'csv', scope: 'router-dispatched runs only', csv: usageToCsv(summary) })
        }
        return toLosslessJson({ action, format: 'json', scope: 'router-dispatched runs only', ...summary })
      }
      if (action === 'clear_cooldowns') {
        const cleared = store.clearCooldowns(args.run_id)
        return toLosslessJson({ action, cleared })
      }
      if (action === 'rate_run') {
        if (!args.run_id) throw new Error('rate_run requires run_id')
        const updated = store.addFeedback(args.run_id, { rating: args.quality, comment: args.comment })
        if (!updated) throw new Error(`No run "${args.run_id}"`)
        return toLosslessJson({ action, runId: args.run_id, quality: updated.quality || null })
      }
      if (action === 'sessions') {
        return toLosslessJson({ action, sessions: listSessions(store.listRuns(500)) })
      }
      if (action === 'prune_sessions') {
        const pruned = pruneSessions(store.listRuns(500), {
          keep: args.keep ?? 50,
          maxAgeMs: typeof args.max_age_ms === 'number' ? args.max_age_ms : null,
        })
        store.replaceRuns(pruned.kept)
        return toLosslessJson({
          action,
          removedCount: pruned.removed.length,
          keptCount: pruned.kept.length,
          sessionCount: pruned.sessions.length,
        })
      }
      if (action === 'inspect_worktree_diff') {
        if (!args.run_id) throw new Error('inspect_worktree_diff requires run_id')
        const run = store.findRun(args.run_id)
        const wt = requireWorktree(run)
        const diff = await readWorktreePatch(wt, { maxBytes: args.max_bytes })
        return toLosslessJson({ action, runId: run.runId, ...diff })
      }
      if (action === 'merge_worktree') {
        if (!args.run_id) throw new Error('merge_worktree requires run_id')
        const run = store.findRun(args.run_id)
        const wt = requireWorktree(run)
        const lock = acquireWorktreeLock(wt.repoRoot)
        if (!lock.acquired) {
          return toLosslessJson({
            action,
            runId: run.runId,
            merged: false,
            error: `Another worktree operation is already running for "${wt.repoRoot}"`,
            lockReason: lock.reason || 'held',
          })
        }
        let res
        try {
          res = await mergeIsolatedWorktree(wt, {
            strategy: args.strategy,
            commitMessage: args.commit_message,
            cleanup: args.cleanup !== false,
          })
        } finally {
          lock.release()
        }
        if (res.merged) {
          store.upsertRun({
            runId: run.runId,
            mergedAt: Date.now(),
            mergeCommit: res.mergeCommit,
            ...(res.cleaned ? { worktreeCleaned: true } : {}),
          })
        } else if (res.cleaned) {
          store.upsertRun({ runId: run.runId, worktreeCleaned: true })
        }
        return toLosslessJson({ action, runId: run.runId, ...res })
      }
      if (action === 'cleanup_worktree') {
        if (!args.run_id) throw new Error('cleanup_worktree requires run_id')
        const run = store.findRun(args.run_id)
        const wt = requireWorktree(run)
        await cleanupIsolatedWorktree({ ...wt, deleteBranch: args.delete_branch === true })
        store.upsertRun({ runId: run.runId, worktreeCleaned: true })
        return toLosslessJson({ action, runId: run.runId, cleaned: true, branchDeleted: args.delete_branch === true })
      }
      if (action === 'prune_worktrees') {
        const cleaned = []
        const skipped = []
        for (const run of store.listRuns(200)) {
          if (!run.worktree || run.worktreeCleaned || run.status === 'dispatched' || run.status === 'running' || run.status === 'queued') continue
          try {
            assertPathWithin(worktreeBase, run.worktree.worktreePath, 'worktree path')
          } catch (err) {
            skipped.push({ runId: run.runId, reason: describeThrown(err) })
            continue
          }
          const lock = acquireWorktreeLock(run.worktree.repoRoot)
          if (!lock.acquired) {
            skipped.push({ runId: run.runId, reason: `merge lock ${lock.reason || 'held'}` })
            continue
          }
          try {
            await cleanupIsolatedWorktree({ ...run.worktree, deleteBranch: args.delete_branch === true }).catch(() => {})
          } finally {
            lock.release()
          }
          store.upsertRun({ runId: run.runId, worktreeCleaned: true })
          cleaned.push(run.runId)
        }
        return toLosslessJson({ action, cleanedCount: cleaned.length, cleaned, skipped })
      }
      if (action === 'runs') {
        return toLosslessJson({ action, runs: store.listRuns(args.limit ?? 15) })
      }
      return toLosslessJson({
        action: 'overview',
        configSource: getConfigSource(),
        localClis: probeLocalClis(),
        cliModels: discoverCliModels(),
        subagentModelSelection: readSubagentModelSelectionStatus(ctx),
        costMeter: await readCostMeterSnapshot(ctx),
        doctor: await buildDoctorReport({ ctx, cfg: currentConfig(), store, queue }),
        cooldowns: store.activeCooldowns(),
        activeJobs: queue.listActive(),
        routeMetrics: store.getRouteMetrics(),
        stats: store.stats(),
        recentRuns: store.listRuns(args.limit ?? 10),
        tierSummary: Object.fromEntries(
          sortTierEntries(currentConfig().tiers).map(([tierId, cur]) => [
            tierId,
            {
              name: cur.name || cur.label || tierId,
              role: cur.role,
              minScore: cur.minScore,
              maxScore: cur.maxScore,
              preferBackend: cur.preferBackend,
              escalateTo: cur.escalateTo,
            },
          ]),
        ),
      })
    },
  })
}
