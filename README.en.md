<div align="center">

# dsh-agent-router

**Route each task to the right model: one router for DSH native subagents and local agent CLIs**

[![CI](https://github.com/qingxuan233/dsh-agent-router/actions/workflows/ci.yml/badge.svg)](https://github.com/qingxuan233/dsh-agent-router/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D24.9.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.x-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)
[![dependencies](https://img.shields.io/badge/runtime%20dependencies-0-0ea5e9)](#development--verification)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[中文](README.md) | English

</div>

`dsh-agent-router` is a zero-runtime-dependency [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin. It classifies task difficulty against configurable tiers (default T1–T4), then routes the work either to **DSH native subagents** or to local **Claude Code / Codex / Gemini / OpenCode** CLIs, with health cooldowns, failure escalation, session resume, Git worktree isolation, and a visual editor inside the DSH Plugin Detail page.

> In one line: **don't burn a frontier model on a light task, and don't hand a hard task to the cheapest model; queue DSH models and local CLIs through one policy.**

---

## Why

- **Cost and latency**: search, summaries, and doc edits do not need a flagship model; cross-module refactors and audits should not go to the cheapest one.
- **Capability boundaries**: DSH native subagents and external CLIs differ; manual switching loses context and sessions.
- **Control**: failed routes must fail over or escalate, repeated failures must cool down, and long jobs must run in the background, be cancelable, and resume later.
- **Visibility**: edit each tier's model chain in the Plugin Detail page instead of hand-writing YAML.

---

## Features

| Feature | Description |
|---|---|
| **Configurable tiers (default T1–T4)** | Default Light / Standard / Hard / Review presets; apply a 4/3/2-tier layout or add, remove, rename, and re-range tiers with custom routing chains and escalation targets. |
| **One chain for both executors** | DSH native models and `claude` / `codex` / `gemini` / `opencode` / `antigravity` (`agy`) CLIs share one ordered candidate chain. |
| **Adaptive CLI selection** | `cliSelection: adaptive` adds installed CLIs and re-ranks only the auto-added block by EWMA; your explicit chain is always tried top to bottom. |
| **Optional local models** | Only with `allowLocalModels: true` are already-registered local/self-hosted DSH providers (Ollama, LM Studio, vLLM, …) considered. Disabled by default. |
| **Cooldowns + escalation** | Exponential-backoff cooldowns; when a whole tier fails, escalation follows the configured next normal tier (default T1→T2→T3). |
| **Async background queue** | `background: true` uses a bounded queue (prefers DSH `ctx.jobs`), wakes the parent on completion, and supports cancel/progress. |
| **Session resume** | Persists `runId`, DSH child session ids, and CLI `session_id` / `thread_id` for follow-ups. |
| **Worktree isolation** | Auto-creates a temporary worktree for concurrent writes in a Git repo, with `inspect_worktree_diff` / `merge_worktree` / `cleanup_worktree`. |
| **Ecosystem links** | Optionally reads `dsh-cost-meter` budget/peak state and `dsh-context` pressure to prefer cheap or local routes. |
| **Visual config + diagnostics** | Manage global policy, tier layout, and every tier chain in-app, then run a one-click environment doctor. |

---

## Tools

| Tool | Purpose |
|---|---|
| `router_plan` | Classify and preview the ranked chain (confidence, blocked routes, cooldowns, EWMA/budget hints) without executing. |
| `router_dispatch` | Route and run a task with failover, escalation, background queue, session persistence, and worktree isolation. |
| `router_continue` | Continue a DSH child or CLI session by `run_id` or subagent name. |
| `router_status` | Inspect overview, runs, config, background jobs, worktree actions; `action: "doctor"` runs environment diagnostics. |

---

## Quick Start

```bash
# Install from GitHub
dsh plugin --profile desktop add git+https://github.com/qingxuan233/dsh-agent-router.git

# Or link a local checkout for development
dsh plugin --profile desktop add link:/path/to/dsh-agent-router
```

> The CLI above only writes the dependency and does not register `dsh.profile.bundles`. For a standard bundle mount, use `npm run profile:install` from the “Install modes” section below, or install from the DSH plugin page.

1. **Fully restart DSH** after installing or switching package paths (client bundle and Typert RPC manifest are cached).
2. Open **Plugins → Installed → dsh-agent-router**, pick a tier layout, and adjust each tier chain.
3. Click **Save Configuration**; changes apply immediately without restart.
4. If unsure, click **Run diagnostics**, or call `router_status` with `doctor`.

> Runtime: Node.js `>= 24.9.0`, DSH `>= 0.2.2-rc.1 < 0.3.0-0`.

---

## Install modes and duplicate-mount check

This plugin must be installed as a **standard bundle**: the dependency is listed in the profile `package.json` and in `dsh.profile.bundles`, and DSH applies the package's own `cordis.patch.yml`.

- Do **not** copy the package's `- insert:` block into the profile (or home-level) `cordis.patch.yml`. A manual mount makes DSH refuse uninstall with “其他配置仍在使用这个组合包的组件” (“other configs still use components from this bundle”).
- On a `manual` / `duplicate` mount, the Plugin Detail page shows a warning above the tier editor, startup logs include the profile path, and the `doctor` action reports a `mount` check.
- Repair: run `node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs repair` in the profile directory (repo developers can use `npm run profile:repair`). Every file that changes is backed up to `$DSH_HOME/backups/agent-router-mount-<timestamp>/` first; the hand-written `- insert:` blocks are removed and the bundle registration is completed. **Fully restart DSH** afterwards.
- Read-only check: `npm run profile:check` from the repo, or `node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs check` for installed users. Uninstall requires that no manual mount remains; `profile-maintenance.mjs uninstall` refuses and asks you to repair first.
- Fresh install or registration fix: from the repo, run `npm run profile:install -- --profile desktop --spec "github:qingxuan233/dsh-agent-router#main"`. It runs `pnpm add` and writes `dsh.profile.bundles`, matching a standard bundle install from the DSH plugin page.
- Note: `dsh plugin --profile desktop add ...` only writes the dependency and does **not** register `dsh.profile.bundles`; on its own it does not create a standard bundle mount in current DSH builds.

### Offline install (air-gapped or restricted network)

```bash
# 1. Pack on a machine with network access (the tarball contains every runtime file; the plugin has no runtime dependencies)
npm pack

# 2. Copy dsh-agent-router-<version>.tgz to the target machine, then install
dsh plugin --profile desktop add file:/absolute/path/dsh-agent-router-<version>.tgz

# 3. Register the standard bundle (equivalent to installing from the plugin page)
node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs install --profile desktop --spec "file:/absolute/path/dsh-agent-router-<version>.tgz"
```

The target machine still needs Node.js `>= 24.9.0` and a compatible DSH. Use `file:` rather than `link:`; `link:` is for local development only.

### Let an AI assistant install it

Paste the block below into an assistant that can run commands, replacing the paths and profile name:

```text
Install dsh-agent-router into DSH profile "desktop" with these constraints:
1. Confirm DSH has fully exited, and back up the profile's package.json and cordis.patch.yml first.
2. Use a standard bundle install; do not paste `- insert:` blocks by hand, and do not change dependencies or settings in the profile that are unrelated to this plugin.
3. Run: node <repo absolute path>/scripts/profile-maintenance.mjs install --profile desktop --spec "file:<absolute tarball path>"
4. Then run node <repo absolute path>/scripts/profile-maintenance.mjs check and confirm state=ok, bundleRegistered=true, and no manual inserts.
5. Report every changed file and the backup location; never read or print any token.
```

---

## Configuration

### Global fields

| Field | Default | Description |
|---|---|---|
| `preferBackend` | `auto` | Global backend bias: `auto` / `dsh` / `cli` / a specific CLI name. |
| `autoEscalate` | `true` | Escalate to the next tier when every candidate in a tier fails. |
| `budgetGuard` | `true` | Use `dsh-cost-meter` budget data to prefer economical/local routes near the limit. |
| `peakAvoidance` | `false` | Prefer non-DeepSeek / local CLIs during DeepSeek 2x peak pricing. |
| `adaptiveRanking` | `true` | Adjust ordering with historical EWMA latency and success rate. |
| `cliSelection` | `static` | `static` follows the configured CLI chain; `adaptive` also adds installed CLIs and ranks only the auto-added block by history. |
| `rankingStrategy` | `healthy` | DSH ordering: `healthy` (EWMA health), `usage-lowest` (least historical usage first), or `round-robin` (rotates each dispatch). Explicit CLI chains keep their order. |
| `cliSandboxArgs` | `{}` | Per-CLI, per-platform extra argv for sandbox flags, e.g. `{ codex: { win32: ["--sandbox", "workspace-write"] } }`. Only the named backend and current platform match; max 8 args, 200 chars each. |
| `allowLocalModels` | `false` | Include local/self-hosted DSH providers as candidates. |
| `localProviders` | `[]` | Explicit provider ids treated as local; empty means auto-detect by id/name/baseURL. |
| `defaultBackground` | `false` | Run external CLI dispatches in the background by default. |
| `useNativeJobs` | `true` | Prefer DSH `ctx.jobs`; fall back to the built-in queue when unavailable. |
| `maxConcurrentCli` | `3` | Max concurrent background CLI jobs. |
| `cooldownMs` | `180000` | Base cooldown after a failed route (exponential backoff). |
| `defaultTimeoutMs` | `300000` | Default CLI timeout. |
| `maxRuns` | `200` | Recent runs retained in the ledger. |
| `ledgerFile` | `~/.dsh/agent-router/state.json` | Optional custom ledger path. |
| `tierLayout` | `default` | `default` merges overrides over the built-in tiers; `custom` makes `tiers` authoritative so removed tiers stay removed. The UI writes `custom`. |
| `tiers.<id>` | built-in | Each tier has `name` / `description` / `role` (`normal` or `review`) / `minScore` / `maxScore` / `preferBackend` / `escalateTo` / `dsh[]` / `cli[]`. Ids start with a letter and may contain digits, `-`, `_`. Optional `toolPolicies` is described below. |

### Declarative `toolPolicies` and graceful degradation

A tier may declare which tools its children should be limited to:

```yaml
T4:
  toolPolicies:
    allow: [read, grep, glob]
    deny: [bash, write, edit]
```

Current DSH subagent APIs reject per-child `toolFilter`/`persona` and require an Agent Preset. The plugin therefore records and validates the declaration but degrades honestly: `router_plan` / `router_dispatch` return `toolPolicy: { declared: true, enforced: false, reason }`, and the `doctor` action reports a `tool-policies` warning. It never pretends the policy is active. For hard enforcement, create an Agent Preset in DSH and select it with `agentPreset`.

### Tier usage statistics (CSV)

`router_status` now accepts `usage`, counting only runs dispatched by this plugin's own ledger so it never double-counts with `dsh-cost-meter`:

```json
{ "action": "usage", "format": "csv" }
```

It returns per-tier runs, success/failure/cancellation, duration, cost, and tokens (input/output/cached/reasoning) plus a `total` row. Without `format` it returns JSON.

### Host compatibility matrix

`compatibility.json` is the single source of truth for host versions and drives the CI Loader matrix, the `doctor`, and this table:

| Host version | Track | Platforms | Notes |
|---|---|---|---|
| `0.2.2-rc.5` | recommended | win32 / darwin / linux | Primary CI baseline: packaged files activated by the real Loader. |
| `0.2.2-rc.1` | legacy | win32 / darwin / linux | Minimum `engines.dsh` version; newer features may require rc.5+. |

`npm run doctor:install` and the `doctor` action both read this file and report the recommended host.

### Profile example

```yaml
- id: agent-router
  config:
    preferBackend: auto
    autoEscalate: true
    cliSelection: adaptive
    allowLocalModels: false
    tiers:
      T1:
        preferBackend: dsh
        dsh:
          - { provider: deepseek-account, model: deepseek-chat }
      T3:
        preferBackend: auto
        cli:
          - { backend: claude, model: opus, effort: high }
```

### Enabling local models (optional)

```yaml
- id: agent-router
  config:
    allowLocalModels: true
    localProviders: []        # auto-detect ollama / lmstudio / vllm, or list ids explicitly
    tiers:
      T1:
        preferBackend: dsh
        dsh:
          - { provider: ollama, model: qwen2.5-coder }
```

The provider must already be **registered in DSH `ctx.llm`** and able to list models. The plugin never starts model servers, proxies requests, or stores credentials.

---

## Tier model (default T1–T4, configurable)

Without any config change the original four tiers still apply:

| Tier | Role | Score range | Typical work | Default strategy |
|---|---|---|---|---|
| **T1 Light** | normal | 0 – 1.5 | search, file scan, log summary, format conversion, simple Q&A | Low-cost Flash/eco models first, then fast CLIs. |
| **T2 Standard** | normal | 1.5 – 3 | scoped implementation, normal bugs, unit tests, scripts | Coding-specialized models or `codex` / `opencode` / `antigravity`. |
| **T3 Hard** | normal | 3 – no limit | cross-module refactors, complex algorithms, deep debugging | Frontier reasoning models or `claude opus`, balanced DSH/CLI. |
| **T4 Review** | review | excluded from score mapping | code review, security audit, cross-validation | Heterogeneous-family read-only/plan CLIs to avoid self-review. |

Classification uses review/code/research intent, hard-engineering keywords, task length, checklist size, and referenced file count. Negated hard signals and pasted code/log blocks are ignored, domain-specific weights keep read-only research lighter, and low confidence near the next normal-tier boundary promotes when several complexity signals agree (default remains T2→T3). Review intent only applies when the task contains no mutating action verb (fix / implement / update / remove, etc.), so “fix the bug found in review” is routed as a normal coding task; use an explicit review tier when you want a read-only pass. Output includes `tier`, `tierName`, `confidence`, `confidenceScore`, and explainable `signals`/`reasons`.

### Tier layout presets

The Plugin Detail page offers three one-click layouts. Only names and score ranges change; tiers with the same id keep their model chains:

| Layout | Tiers | When to use |
|---|---|---|
| **Default 4-tier** | T1(0–1.5) / T2(1.5–3) / T3(3–∞) / T4(review) | Same behavior as the old version; recommended for most users. |
| **Compact 3-tier** | T1(0–2) / T2(2–∞) / T4(review) | Skip the middle tier but keep a dedicated review tier. |
| **Fast 2-tier** | T1(0–2.5) / T3(2.5–∞) | Only “fast” and “deep”; review intent falls back to the highest normal tier. |

### Adding and removing tiers

- **Add**: enter a name and choose a template (blank normal / light / standard / hard / review). The plugin generates the id and score range; appending after an unbounded tier automatically caps that tier's upper bound.
- **Remove**: confirmation required; at least one normal tier must remain; any `escalateTo` pointing at the removed tier is rewritten to its escalation target or the next normal tier.
- **Review tier**: `role: review`; excluded from score mapping and only selected for review/audit intent. If several review tiers exist, the one that sorts first by id handles review intent (the others stay reachable via an explicit tier or an escalation target). If no review tier exists, review tasks use the highest normal tier.
- **Escalation**: the dropdown shows tier names; normal tiers may target any other tier, and review tiers default to no escalation.

### Score ranges (advanced)

- Normal tiers use `[minScore, maxScore)`; leave `maxScore` blank for no upper limit.
- Ranges stay under “Advanced settings”; most users never need them. Overlapping ranges, duplicate names, invalid routes, and invalid escalation targets are repaired automatically and reported as auto-fixes on save/import; only issues that cannot be repaired safely (for example a map with no normal tier) are blocked.
- Hand-edited Profile YAML, legacy `state.json`, and UI imports share the same normalization rules, so a config that loads from YAML is no longer rejected when pasted into the import box.
- Gaps between ranges are allowed; ranges do not have to be contiguous.

### Migrating from configVersion 1

Old configs (`configVersion: 1`, only T1–T4 chains) migrate automatically to `configVersion: 2`:

- Old `label` becomes `name`; `description`, `role`, `minScore`, and `maxScore` are filled in.
- T4 is recognized as the review tier (`role: review`) and is excluded from score mapping.
- Missing tiers are filled from the default four-tier preset; user `dsh` / `cli` / `preferBackend` / `escalateTo` values are preserved.
- Unknown fields are preserved. The first UI save writes `tierLayout: custom` plus the complete tier map; afterwards removed tiers stay removed.
- Migration happens in memory at startup, so the YAML may still show `configVersion: 1` until the first save; behavior is unaffected.

---

## Adaptive CLI selection

- **static (default)**: uses exactly each tier's `cli[]` order and only filters out missing CLIs.
- **adaptive**: on top of the configured chain it:
  1. appends installed CLIs that were not configured (tier-heuristic order);
  2. re-ranks only the auto-added block using EWMA latency and recent success;
  3. keeps your explicit CLI order top-to-bottom and never changes an explicit `model` / `effort`.
- Antigravity CLI ships as `agy`; the plugin maps the backend id automatically. Complete one interactive login before headless use.
- Every CLI must be installed and logged in by the user; the plugin only probes `PATH` and local config files, and never reads tokens.

---

## Diagnostics and troubleshooting

Click **Run diagnostics** in the Plugin Detail page, or ask the agent to call:

```json
{ "action": "doctor" }
```

`router_status` checks the DSH `ctx.llm` catalog, `subagent-model-selection`, local CLIs, CLI selection mode, local models, `ctx.jobs`, `dsh-cost-meter`, the ledger, and the background queue, with actionable hints.

Install-layer problems (missing packaged files, exports pointing at absent files, an unpublished bundle patch) are diagnosable without starting DSH:

```bash
node node_modules/dsh-agent-router/scripts/doctor-install.mjs            # human-readable
node node_modules/dsh-agent-router/scripts/doctor-install.mjs --json     # machine-readable, exit code 1 on errors
node node_modules/dsh-agent-router/scripts/doctor-install.mjs --profile desktop  # include mount state
```

`--package <dir>` checks any extracted or installed copy; the doctor only reads the manifest and file existence — it never loads the plugin or touches the network.

| Symptom | Checklist |
|---|---|
| Blank settings page / `service unavailable` | Fully restart DSH after upgrading; confirm the plugin is enabled; run diagnostics to verify RPC mounting. |
| Native subagents don't switch models | Enable `subagent-model-selection-settings` and add target models to `allowedModels`. |
| CLI shows as missing | Ensure the command is on `PATH` and logged in; on Windows the plugin resolves `.cmd` shims. |
| Local models never appear | Confirm the provider is registered in DSH `ctx.llm` and lists models; optionally set `localProviders`. |
| No worktree created | The directory is not a Git repo or writes are read-only; non-Git dirs fall back to normal execution. |
| Routes stay cooled down | Use `router_status` `clear_cooldowns`, and inspect recent failure reasons. |

---

## Scope and non-goals

Coexistence rules (namespaces, storage, graceful degradation) plus the deliberately rejected items and the directions that belong in separate plugins are documented in [docs/BOUNDARIES.md](docs/BOUNDARIES.md).

**Fits**

- Routing between DSH native models and local agent CLIs by difficulty.
- Workflows that need failover, escalation, cooldowns, session resume, background jobs, and worktree isolation.
- Users who already have CLIs installed/logged in, or local/remote models registered in DSH.

**Not responsible for**

- **No model proxy**: no HTTP gateway, no API forwarding, no API-key management.
- **No model hosting/downloads**: local models must be registered and running in DSH first.
- **No DSH lifecycle replacement**: it only calls `startActivation` / `sendMessage`, obeying DSH depth, permission, and allowlist limits.
- **No CLI guarantee**: installation, login, quota, and version compatibility are the user's responsibility.
- **No business-code editing**: apart from what dispatched subagents/CLIs do, the plugin does not edit code.
- **Worktree only for Git repos**: bare repos or insufficient permissions fall back.
- **Not a generic job queue**: the background queue only serves this plugin's dispatches.

---

## Security and privacy

- The ledger lives at `~/.dsh/agent-router/state.json` (overridable via `ledgerFile`) and stores run status, cooldowns, and aggregate metrics.
- CLI discovery reads only model names and defaults from common config files, never credentials.
- Local-model detection is string matching on provider id/name/baseURL; it performs no network probing.
- Everything runs locally; the plugin has no telemetry or external reporting.

---

## Development & verification

```bash
npm run build:client   # regenerate client.js after editing client/src/
npm test               # unit tests (classification, routing, queue, schema, doctor, …)
npm run verify         # manifest, schema, locale, Typert parity, syntax
npm run release:check  # version, market index, npm pack contents and size
npm run smoke:dsh      # real DSH temporary-profile load smoke (auto-skips if dsh is absent)
npm run market:index   # regenerate the local market index
```

> This repository only performs local verification and artifact generation. `npm publish`, tagging, and market index deployment require explicit maintainer approval. See [docs/RELEASE.md](docs/RELEASE.md).

### Repository layout

| Path | Purpose |
|---|---|
| `index.js` | Host entry: `apply` / `inject` / tool registration |
| `lib/` | Router core: classification, tiers, config, candidates, sessions, ledger |
| `lib/router/rpc.js` | RPC service exposed to the browser client |
| `client/src/` | Browser bundle sources; `client.js` is generated |
| `scripts/` | Build, verification, market index, smoke tests |
| `test/` | `node --test` suites (unit, CLI fixtures, contract e2e) |
| `docs/` | Architecture detail, release process, marketplace copy |
| `market/` | Generated marketplace index and icons |

### Contributing

- Setup, the four gates, and commit conventions are in [CONTRIBUTING.md](CONTRIBUTING.md).
- Release history is in [CHANGELOG.md](CHANGELOG.md).
- Report security issues privately via [SECURITY.md](SECURITY.md); do not open a public issue.
- Community standards are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

---

## License

MIT
