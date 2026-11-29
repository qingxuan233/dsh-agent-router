# dsh-agent-router

[中文](README.md) | English

A zero-dependency [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) bundle plugin for **multi-agent collaboration** and **difficulty-based model routing (T1–T4)** across both DSH native subagents and local agent CLIs (`claude`, `codex`, `gemini`, `opencode`), featuring a built-in **DSH Plugin Detail configuration UI**.

## Features

- **Difficulty Tier Routing (T1–T4)**:
  - **T1 (Light / Reconnaissance)**: search, file scan, summarization -> fast low-cost models (`deepseek-v4.1-flash-eco`, `glm-5.3-flash`, `mimo-v2.6-flash`, `gemini flash`).
  - **T2 (Standard / Execution)**: scoped implementation, unit tests, bug fixes -> coding models / `codex` / `opencode`.
  - **T3 (Hard / Architecture & Deep Debug)**: cross-module refactors, complex debugging -> frontier models (`gemini-4-hydrogen-high`, `deepseek-v4-pro`) / `claude opus`.
  - **T4 (Review / Cross-Model Audit)**: code review and security audit -> heterogeneous cross-family reviewer in read-only/plan mode.
- **Visual Configuration in DSH Plugin Detail Page**:
  - Open **Plugins → Installed → dsh-agent-router** to reorder, add, or remove DSH model routes and local CLI routes per tier, pick directly from live `ctx.llm` and discovered local CLI models, clear cooldowns, and hot-save without restarting DSH.
- **Per-CLI Model & Effort Forwarding + Windows Shim Resolution**:
  - Forwards explicit model/provider/effort flags to `claude`, `codex` (`-m`, `-c model_provider`, `-c model_reasoning_effort`), `gemini` (`-m`, `--skip-trust`), and `opencode` (`-m provider/model`, `--variant`).
  - Resolves npm `.cmd` wrappers on Windows directly to `.exe` or `node <script>` spawns.
- **Health Cooldowns, Auto-Escalation & Concurrency Protection**:
  - Exponential-backoff cooldowns, automatic failover along the candidate chain, optional `T1 → T2 → T3` escalation, session resume via `router_continue`, and automatic Git worktree isolation when concurrent writes hit the same Git workspace.
- **Ecosystem Linkage (`dsh-cost-meter` & `dsh-context`)**:
  - Reads `dsh-cost-meter` local budget & 2x peak pricing state (without blocking on slow network queries) to apply budget-guard downgrades and optional peak-hour avoidance, and surfaces spend/budget/peak badges in the Plugin Detail UI.
  - Monitors parent context pressure (≥ 65% occupancy) to recommend offloading heavy subtasks into isolated subagents/CLIs, while native DSH dispatches appear live in `dsh-context`'s Fleet view.
- **Native Profile Config, Async CLI Queue & Worktree Merge Loop (v1.3.0+)**:
  - Exports a zero-dependency Standard Schema `Config` (`status: "schema"`) persisted via `configEditor` into the active profile's `cordis.patch.yml` (with legacy `state.json` migration).
  - Supports `background: true` bounded async CLI queues with parent wakeup, a custom `router_dispatch` tool card, `inspect_worktree_diff` / `merge_worktree` workflows, and EWMA adaptive ranking.

## Tools

| Tool | Purpose |
|---|---|
| `router_plan` | Classify task difficulty (T1–T4), preview candidate chain, EWMA adjustments, and allowlist/cooldown diagnostics without executing. |
| `router_dispatch` | Route & run a task on DSH or a local CLI with failover, optional escalation, `background: true` async queue, and optional worktree isolation. |
| `router_continue` | Continue an existing DSH subagent or CLI session by `run_id`. |
| `router_status` | Inspect CLIs, config, active background jobs (`active_jobs`/`cancel_run`), Worktree patch/merge (`inspect_worktree_diff`/`merge_worktree`/`cleanup_worktree`/`prune_worktrees`), or clear cooldowns. |

See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for architecture notes and the roadmap for future milestones.

## Install

```bash
dsh plugin --profile desktop add git+https://github.com/qingxuan233/dsh-agent-router.git
```

Restart DSH once after installing or changing package paths so DSH loads the client bundle and Typert RPC manifest.

> **Manifest note**: the `dshhub` block in `package.json` is private registry metadata for this repository; DSH itself does not consume it. The official DSH plugin market uses a standalone `index.json` (`format: 1`). The `dshhub` checks in `npm run verify` only enforce this repository's internal consistency.
>
> **Runtime requirement**: like DSH itself, this plugin requires Node.js `>=24.9.0`.

## Test

```bash
node --test --test-isolation=none test/router.test.mjs

# Real DSH load smoke test (skipped automatically when dsh is not installed)
npm run smoke:dsh
```

## License

MIT
