/**
 * System prompt section describing router tools and usage guidance.
 * @module dsh-agent-router/lib/router/system-prompt
 */

import { DISPATCH_TOOL } from './tools.js'

export function registerRouterSystemPrompt(ctx) {
  // Inject concise orchestration & difficulty-routing guidance when router_dispatch is visible
  const sectionOrder = typeof ctx.systemPrompt?.getSectionOrder === 'function'
    ? (ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT') ?? 2800) + 10
    : 2810
  ctx.systemPrompt.section({
    name: 'tool:agent_router',
    order: sectionOrder,
    text: (context) => {
      const visible = context.scope === undefined
        ? ctx.tools.get(DISPATCH_TOOL)
        : ctx.tools.get(DISPATCH_TOOL, context.scope, context.toolSet)
      if (visible === undefined) return ''
      return [
        'Multi-agent difficulty routing (`router_plan`, `router_dispatch`, `router_continue`, `router_status`):',
        '- Route subtasks by complexity. Tiers are configurable; the default four-tier preset is T1 (search/summary/light) -> fast flash models; T2 (scoped coding/tests) -> coding models/Codex; T3 (architecture/complex debug) -> frontier models/Claude Opus; T4 (independent review/audit) -> heterogeneous cross-family reviewer. Use `router_status({ action: "config" })` to inspect custom tier ids/names.',
        '- For parallel write tasks via external CLIs, set `use_worktree: true` (or `background: true` for non-blocking execution); inspect diffs with `router_status({ action: "inspect_worktree_diff" })` and merge cleanly via `merge_worktree`.',
        '- Reuse existing CLI or subagent context with `router_continue` instead of restarting from scratch.',
      ].join('\n')
    },
  })
}
