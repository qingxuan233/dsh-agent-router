# dsh-agent-router

[中文](README.zh.md) | English

A zero-dependency [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) bundle plugin for **multi-agent collaboration** and **difficulty-based model routing** across both DSH native subagents and local agent CLIs (`claude`, `codex`, `gemini`, `opencode`).

## Features

- **Difficulty Tier Routing (T1–T4)**:
  - **T1 (Light / Reconnaissance)**: search, file scan, summarization -> fast low-cost models (e.g. `deepseek-v4.1-flash-eco`, `glm-5.3-flash`, `gemini flash`).
  - **T2 (Standard / Execution)**: scoped implementation, unit tests, bug fixes -> coding models / `codex` / `opencode`.
  - **T3 (Hard / Architecture & Deep Debug)**: cross-module refactors, complex debugging -> frontier models / `claude opus`.
  - **T4 (Review / Cross-Model Audit)**: code review and security audit -> heterogeneous cross-family reviewer in read-only/plan mode.
- **Unified DSH + Local CLI Orchestration**: dispatches to native DSH `subagent` (`spawn`, validated against live `ctx.llm` + Session `subagent/model-selection-policy`) as well as local CLIs (`claude`, `codex`, `gemini`, `opencode`).
- **Windows-safe Shim Resolution**: resolves npm `.cmd` wrappers directly to `.exe` or `node <script>` spawns so multiline/Unicode prompts never break under `cmd.exe`.
- **Health Cooldowns & Failure Escalation**: tracks transient failures with exponential-backoff cooldowns, fails over along the candidate chain, and optionally escalates from `T1 -> T2` or `T2 -> T3`.
- **Session Continuation (`router_continue`)**: saves DSH child ids and CLI `session_id` / `thread_id` in `~/.dsh/agent-router/state.json` so any run can be resumed cleanly.
- **Optional Git Worktree Isolation**: `use_worktree: true` isolates parallel CLI writes in a dedicated branch under OS temp space and reports `git status` / `diff --stat`.

## Tools

| Tool | Purpose |
|---|---|
| `router_plan` | Classify task difficulty (T1–T4) and preview the healthy candidate chain without executing. |
| `router_dispatch` | Route & run a task on DSH or a local CLI with failover, optional escalation, and optional worktree isolation. |
| `router_continue` | Continue an existing DSH subagent or CLI session by `run_id`. |
| `router_status` | Inspect detected CLIs, active cooldowns, recent run ledger, or clean up worktrees. |

## Install (Local Link)

```bash
dsh plugin --profile desktop add link:/path/to/dsh-agent-router
```

Or add it via DSH **Plugins -> Add Plugin -> Local directory** and restart DSH.

## Visual Configuration in DSH Plugin Detail Page

Open **Plugins → Installed → dsh-agent-router** in DSH to manage routing directly in the UI:

- **T1–T4 Routing Editor**: reorder, add, or remove DSH native model routes and local CLI routes per tier.
- **Live DSH Model Catalog Picker**: pick providers, models, and reasoning efforts directly from your active DSH `ctx.llm` registry.
- **Health & Global Policy**: inspect detected local CLIs, clear circuit-breaker cooldowns, toggle auto-escalation, and adjust timeouts.
- **Hot Reload**: changes save to `~/.dsh/agent-router/state.json` and apply immediately without restarting DSH.

## Profile YAML Configuration (Optional)

You can also set base overrides in your profile's `cordis.patch.yml`:

```yaml
- id: agent-router
  config:
    cooldownMs: 180000
    defaultTimeoutMs: 300000
    autoEscalate: true
    preferBackend: auto   # auto | dsh | cli | claude | codex | gemini | opencode
    tiers:
      T2:
        dsh:
          - { provider: open-design, model: kimi-k2.7-code }
        cli:
          - { backend: codex }
```

## Test

```bash
npm test
```

## License

MIT
