# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Releases before `1.7.0` are documented in the git history.

## [Unreleased]

## [1.10.0] - 2026-11-29

### Added

- `compatibility.json` is the host support matrix (recommended and legacy
  releases with tracks and platforms). `verify` validates it against
  `package.json`, the install doctor and `router_status` `doctor` read it, the
  README (zh/en) renders the table, and CI builds a real-Loader job for every
  listed host. A baseline whose host package is not published is skipped with
  an explicit warning instead of failing.
- Declarative per-tier `toolPolicies` (`allow`/`deny`). Values are validated and
  sanitized. Because current DSH subagent APIs reject per-child `toolFilter`,
  plan/dispatch report `toolPolicy: { declared, enforced: false, reason }` and
  the doctor warns; the plugin never pretends the policy is enforced.
- `cliSandboxArgs`: per-CLI, per-platform extra argv for sandbox flags, bounded
  to 8 arguments of 200 characters. Only the named backend and current platform
  receive them.
- Same-candidate CLI retry discipline: transient errors are retried at most
  twice (250 ms/750 ms backoff); timeouts are not retried so a full timeout
  budget is never tripled.
- `rankingStrategy`: `healthy` (default, existing EWMA behaviour),
  `usage-lowest`, and `round-robin`. Explicit CLI chains keep their order.
- `router_status({ action: "usage" })` aggregates runs dispatched by this
  plugin by tier — runs, success/failure/cancel, duration, cost, and
  input/output/cached/reasoning tokens — with optional `format: "csv"`.
  Sibling plugins keep their own totals, so nothing is double-counted.
- Release workflow derives the npm dist-tag from the tag: plain versions publish
  to `latest`, `-next.N` to `next`, and `-alpha.N` to `alpha`. Documented in
  `docs/RELEASE.md`.
- CI adds a Loader matrix that installs the packed tarball into an isolated
  profile for each host baseline in `compatibility.json`.

## [1.9.5] - 2026-11-29

### Added

- Runs now carry an `attemptId` lease. Background queue updates and completions
  are applied only while the lease is current, so a late CLI result cannot
  overwrite a newer `router_continue` or a rotated attempt. Superseded results
  are dropped instead of notifying the parent with stale data.
- `scripts/doctor-install.mjs` (`npm run doctor:install`) verifies the published
  manifest without loading DSH: identity, version, exports targets, required
  files, `files` whitelist, bundle patch, client platform, and engines. It
  supports `--json`, `--package <dir>`, and `--profile <name>` (adds mount
  state) and exits non-zero on errors.
- Regression test hashes the router system-prompt section and tool descriptors
  across repeated reads and routing calls to catch prompt-prefix drift.

## [1.9.4] - 2026-11-29

### Added

- `scripts/run-tests.mjs` is the single test entry point: it runs every
  `test/*.test.mjs` suite in its own process with a 10-minute per-suite timeout
  (`DSH_TEST_SUITE_TIMEOUT_MS` overrides it) and aggregates the exit code. Both
  `npm test` and `npm run test:coverage` use it.
- README (zh/en) documents offline installation from an `npm pack` tarball and a
  copy-paste prompt for letting an AI assistant perform the install.

### Fixed

- The run ledger now quarantines a corrupt `state.json` to
  `state.json.corrupt-<timestamp>` instead of throwing or silently discarding
  it, so the plugin starts with empty state while the damaged file stays for
  inspection.
- Ledger writes retry the atomic rename on Windows `EPERM`/`EBUSY`/`EACCES` and
  fall back to an in-place write, matching the resilience other DSH plugins use
  when antivirus or indexers briefly lock the file. Temp files are removed.

## [1.9.3] - 2026-11-29

### Fixed

- `npm run release:check` now parses both `npm pack --dry-run --json` shapes:
  the array printed by npm 11 and the object keyed by package name printed by
  npm 12. The release workflow installs `npm@latest`, so npm 12 made the old
  `JSON.parse` throw and failed `prepublishOnly` before any upload happened.

### Notes

- 1.9.1 and 1.9.2 were tagged but never published; their release runs failed
  in `prepublishOnly`. 1.9.3 supersedes them.

## [1.9.2] - 2026-11-29

### Fixed

- Release workflow: drop `registry-url` from `actions/setup-node`. It wrote an
  `.npmrc` entry with an unresolved `${NODE_AUTH_TOKEN}` placeholder, which
  breaks npm Trusted Publishing because OIDC supplies no such token. Auth still
  comes from GitHub OIDC, and `npm publish --provenance` is unchanged.

### Notes

- 1.9.1 was tagged but its release run failed at the publish step, so 1.9.1 was
  never published. 1.9.2 supersedes it.

## [1.9.1] - 2026-11-29

### Changed

- Release-only patch: no functional changes since 1.9.0. Bumped to validate npm
  Trusted Publishing through the tag-driven OIDC workflow.

## [1.9.0] - 2026-11-29

### Added

- `lib/profile-mount.js` inspects how the plugin is mounted: standard bundle,
  manual `- insert:` mount, duplicate (both), or unknown/ambiguous profile. It
  reads the profile and home `cordis.patch.yml` plus `dsh.profile.bundles` and
  produces actionable Chinese issues without ever throwing.
- `scripts/profile-maintenance.mjs` with `check`, `repair`, `install`, and
  `uninstall` subcommands, plus `npm run profile:check` / `npm run profile:repair`.
  The script ships in the npm package so installed users can repair their
  profile.
- The Settings page shows a mount warning above the tier editor, activation
  logs one warning for manual/duplicate mounts, `getState` exposes a read-only
  `mount` field, and `doctor` adds a `mount` check.

### Changed

- `applyMountRepair` backs up every file it changes to
  `$DSH_HOME/backups/agent-router-mount-<yyyyMMdd-HHmmss>/` before removing
  hand-written insert blocks and ensuring `dsh-agent-router` is listed in
  `dsh.profile.bundles`.

### Fixed

- Manual mounts that caused DSH to refuse uninstall (“其他配置仍在使用这个组合包的组件”)
  are now detected and repairable; uninstall refuses until `repair` has run.
- README (zh/en) documents standard bundle installation, the duplicate-mount
  warning, backup location, restart requirement, and uninstall prerequisites.

## [1.8.0] - 2026-11-29

### Changed

- Review intent now requires a review request **without** an un-negated mutating
  action verb. Tasks such as “fix the bug found in review” stay on a normal tier
  instead of being routed to the read-only review tier.
- Importing or saving a config now repairs recoverable problems (overlapping
  ranges, duplicate names, invalid routes, invalid escalation targets, invalid
  ids, tier-count truncation, empty maps) and reports them as warnings. Only
  unrecoverable problems, such as a map without any normal tier, are rejected.
  Profile and legacy `state.json` loading share the same rules.
- Removing the review role from a tier assigns it a valid range after the highest
  normal tier instead of `[0, ∞)`, which used to overlap other tiers and block
  saving.

### Added

- Unknown tier-level fields are preserved across normalization, saves, and tier
  layout switches, so configs written by newer builds are not silently
  downgraded.
- `saveConfig` returns an optional `warnings` array; the Settings page shows
  auto-fixes after save, import, and preset changes.
- `smoke:dsh` now activates the packaged entry and asserts the four tools, the
  full RPC surface, and a live `testPlan` call before composing the DSH config.

### Fixed

- `maxScore: null` is treated as an explicit “no upper bound” instead of
  inheriting the previous bound; the compact preset’s top tier is really
  unbounded after normalization.
- A layout with a single normal tier is scored as `standard` instead of `light`.
- An explicit `escalateTo: null` is honored by plan, dispatch, and subagent
  failover instead of escalating to the next tier.
- Escalating into a review tier keeps the review tier’s read-only permission.
- `testPlan` classifies with the active tier map, resolves tier ids/names, and
  uses the correct tier band.
- Explicit review-tier classification reports a review score instead of the
  object-key index.

### Documentation

- README (zh/en) documents the review-intent rule and the repair-vs-block
  behavior for imports.
- `docs/RELEASE_CHECKLIST.md` became a snapshot that points to `docs/RELEASE.md`
  as the living checklist; historical 1.3.0 plan documents are marked archived.

## [1.7.2] - 2026-11-29

### Fixed

- Explicit `null` tier bounds survive normalization; `undefined`/empty still
  inherit.
- Single-tier layouts score as `standard`.
- Explicit `escalateTo: null` is respected during escalation.
- `testPlan` uses the active tier map and resolves tier names.
- Escalation into a review tier runs read-only.
- Explicit review-tier scoring no longer depends on object key order.

## [1.7.1] - 2026-11-29

### Fixed

- `repairRanges` narrows an unbounded previous tier instead of only raising the
  next tier’s lower bound, so repaired tier maps no longer overlap.
- Review-tier selection uses sorted tier order instead of object key order when
  several review tiers exist.

## [1.7.0] - 2026-11-29

### Added

- Configurable difficulty tiers (`config.tiers`, `config.tierLayout`), tier
  layout presets (default four-tier, compact three-tier, fast two-tier), tier
  add/remove, per-tier names, descriptions, score ranges, and escalation targets.
- `configVersion: 2` with automatic in-memory migration from version 1
  (`label` → `name`, T4 treated as the review tier, missing metadata filled,
  unknown top-level fields preserved).
- Settings page tier editor with templates, add/remove, score-range advanced
  settings, and validation.

### Changed

- The fixed four-tier wording was replaced by configurable tiers across README
  (zh/en), tool output, and diagnostics. Defaults remain T1–T4.

## Earlier releases

Versions before `1.7.0` (0.x through 1.6.0) predate this changelog. Use
`git log --oneline --decorate` and `docs/` snapshots for their history.
