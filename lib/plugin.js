/**
 * Plugin composition root: wires persisted state, config management, event
 * listeners, tools, system prompt, and RPC together.
 * @module dsh-agent-router/lib/plugin
 */

import { randomUUID } from 'node:crypto'

import { nextEscalationTier } from './classifier.js'
import { unwrapConfigObject } from './config-schema.js'
import { buildBaseConfig } from './config-normalize.js'
import { LegacyConfigStore } from './legacy-config.js'
import { RouterStore } from './ledger.js'
import { RouterJobRunner } from './job-runner.js'
import { inspectMount } from './profile-mount.js'
import { createConfigManager } from './router/config-manager.js'
import { mountRouterRpc } from './router/rpc.js'
import { registerRouterSystemPrompt } from './router/system-prompt.js'
import { registerRouterTools } from './router/tools.js'
import { describeThrown } from './router/util.js'

export function install(ctx, raw) {
  const settings = unwrapConfigObject(raw)
  const baseConfig = buildBaseConfig(settings)

  // Warn once about hand-written mounts; never block activation.
  try {
    const mount = inspectMount()
    if (mount.state === 'manual' || mount.state === 'duplicate') {
      ctx.logger?.warn?.(
        `dsh-agent-router: 检测到非标准挂载（${mount.state}），profile: ${mount.profileDir || mount.files?.homePatch || 'unknown'}。请在 profile 目录运行 profile-maintenance.mjs repair 并重启 DSH。`,
      )
    }
  } catch {
    // Mount inspection is advisory only.
  }

  // The plugin ships its own settings UI, so opt out of the auto-generated form.
  const settingsForms = ctx.get?.('settings')
  if (settingsForms && typeof settingsForms.configure === 'function') {
    ctx.effect?.(() => {
      try {
        return settingsForms.configure({ auto: false }, ctx.fiber)
      } catch {
        return () => {}
      }
    }, 'dsh-agent-router: settings page policy')
  }

  const store = new RouterStore({
    filePath: baseConfig.ledgerFile,
    maxRuns: baseConfig.maxRuns,
    cooldownMs: baseConfig.cooldownMs,
    logger: ctx.logger,
  })
  const queue = new RouterJobRunner({
    ctx,
    maxConcurrent: baseConfig.maxConcurrentCli,
    useNativeJobs: baseConfig.useNativeJobs,
  })
  ctx.effect?.(() => () => queue.dispose(), 'dsh-agent-router: background job runner')

  // Subscribe to volatile Config ref updates (from configEditor / cordis.patch.yml)
  if (raw && typeof raw === 'object') {
    for (const ref of Object.values(raw)) {
      if (ref && typeof ref.subscribe === 'function') {
        const unsub = ref.subscribe(() => {
          const live = buildBaseConfig(unwrapConfigObject(raw))
          Object.assign(baseConfig, live)
          store.cooldownMs = live.cooldownMs
          store.setMaxRuns(live.maxRuns)
          store.setFilePath(live.ledgerFile)
          queue.setMaxConcurrent(live.maxConcurrentCli)
          queue.setUseNativeJobs(live.useNativeJobs)
        })
        ctx.effect?.(() => unsub, 'dsh-agent-router: volatile config sync')
      }
    }
  }

  const legacyConfig = new LegacyConfigStore(store)

  const {
    canUseProfileEditor,
    getConfigSource,
    currentConfig,
    saveRouterConfig,
    resetRouterConfig,
  } = createConfigManager({ ctx, store, queue, legacyConfig, baseConfig, raw })

  const activeWriteDirs = new Map()

  const notifyParentAgent = (caller, text, source) => {
    if (!caller) return
    try {
      const liveAgent = ctx.agents?.get?.(caller.id) || caller
      if (liveAgent?.ctx?.fiber?.state !== undefined && liveAgent.ctx.fiber.state !== 2) return
      const msg = {
        id: randomUUID(),
        role: 'user',
        source: source || { kind: 'user' },
        content: [{ type: 'text', text }],
      }
      if (liveAgent.status === 'running' && typeof liveAgent.steer === 'function') {
        liveAgent.steer(msg)
      } else if (typeof liveAgent.followup === 'function') {
        liveAgent.followup(msg)
      }
    } catch (err) {
      ctx.logger?.warn?.(`dsh-agent-router: could not notify parent agent: ${describeThrown(err)}`)
    }
  }

  ctx.on?.('agent/disposed', ({ agent }) => {
    const sid = agent?.session?.id || agent?.id
    if (sid) queue.cancelByParent(sid, 'parent session disposed')
  })

  // Track DSH native subagent completions back into the ledger
  ctx.on?.('subagent/end', (info) => {
    if (!info) return
    const run = store.findRun(info.id) || store.findRun(info.name)
    if (!run || run.backend !== 'dsh') return
    const ok = info.stopReason === 'completed'
    const durationMs = run.startedAt ? Math.max(0, Date.now() - run.startedAt) : undefined
    const lastText = Array.isArray(info.lastAssistantMessage)
      ? info.lastAssistantMessage
          .filter(b => b && b.type === 'text' && typeof b.text === 'string')
          .map(b => b.text)
          .join('')
          .slice(0, 500)
      : undefined
    store.recordRouteMetric(run.routeKey, { ok, durationMs })
    if (ok) {
      store.recordSuccess(run.routeKey)
      store.upsertRun({
        runId: run.runId,
        status: 'completed',
        childId: info.id,
        stopReason: info.stopReason,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(lastText ? { summary: lastText } : {}),
      })
    } else {
      const reason = `subagent ended: ${info.stopReason || 'failed'}`
      store.recordFailure(run.routeKey, reason)
      const liveTiers = currentConfig().tiers
      const escTier = nextEscalationTier(run.tier, liveTiers)
      store.upsertRun({
        runId: run.runId,
        status: 'failed',
        childId: info.id,
        stopReason: info.stopReason,
        ...(durationMs !== undefined ? { durationMs } : {}),
        escalationSuggested: escTier,
        ...(lastText ? { summary: lastText } : {}),
      })
      if (escTier) {
        ctx.logger?.info?.(`dsh-agent-router: DSH run ${run.runId} (${run.tier}) failed; consider router_dispatch with tier=${escTier}`)
      }
    }
  })

  registerRouterTools({
    ctx,
    store,
    queue,
    currentConfig,
    getConfigSource,
    notifyParentAgent,
    activeWriteDirs,
  })
  registerRouterSystemPrompt(ctx)
  mountRouterRpc(ctx, {
    store,
    queue,
    currentConfig,
    getConfigSource,
    saveRouterConfig,
    resetRouterConfig,
    canUseProfileEditor,
    legacyConfig,
  })
}
