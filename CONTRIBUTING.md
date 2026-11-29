# Contributing

Thanks for helping improve `dsh-agent-router`. This project values small,
reviewable changes and evidence-backed fixes.

## Requirements

- Node.js `>= 24.9.0` (the test runner uses `node --test`).
- DeepSeek Harness `>= 0.2.2-rc.1 < 0.3.0-0` for real profile testing.
- No package install is required: the package has **zero runtime dependencies**
  and no lockfile; `npm run <script>` works from a fresh clone.

## Setup

```bash
git clone https://github.com/qingxuan233/dsh-agent-router.git
cd dsh-agent-router
npm run verify
npm test
```

Install into a DSH profile only when you need end-to-end testing:

```bash
dsh plugin --profile desktop add git+https://github.com/qingxuan233/dsh-agent-router.git
```

Use an absolute `link:` only for local development, and restart DSH fully after
switching sources (the browser bundle and Typert RPC manifest are cached).

## Gates

Every change must pass all four gates. CI runs the first three on Linux and
Windows; run them locally before opening a PR.

```bash
npm run verify        # manifest, exports, locales, schema/Typert/client consistency, syntax
npm test              # unit + CLI fixture + e2e contract tests
npm run release:check # version, market index, tarball contents and size
npm run smoke:dsh     # packaged entry activation + temporary DSH profile load
```

`npm run smoke:dsh` always runs the activation phase and skips the real DSH
composition phase when `dsh` is not on `PATH`.

## Repository layout

| Path | Purpose |
|---|---|
| `index.js` | Host entry: `apply`, `inject`, tool registration |
| `lib/` | Router core (classification, tiers, config, candidates, sessions, ledger) |
| `lib/router/rpc.js` | RPC service exposed to the browser client |
| `client/src/` | Browser bundle sources; `client.js` is generated |
| `scripts/` | Build, verification, market index, smoke tests |
| `test/` | `node --test` suites (unit, CLI fixtures, contract e2e) |
| `docs/` | Architecture detail, release process, marketplace copy |
| `market/` | Generated marketplace index and icons |

## Change rules

- **Regenerate the client**: after editing `client/src/`, run
  `npm run build:client` and commit `client.js`. `npm run verify` fails on drift.
- **Config changes**: `configVersion` is `2`. If you change the tier schema or
  normalization, update `lib/tier-presets.js`, the Config schema, the client, the
  migration notes in both READMEs, and add tests.
- **RPC changes**: update `lib/rpc-contract.js`, `lib/typert.host.js`, and the
  client together; `verify` checks the three-way consistency.
- **Behavior changes**: add a regression test that fails before the fix, update
  README (zh/en) when user-visible, and state migration/rollback in the PR.
- **Dependencies**: keep runtime dependencies at zero. A new dependency needs a
  strong justification and a security review.
- **Docs**: keep `docs/RELEASE.md` as the single living release checklist;
  `docs/RELEASE_CHECKLIST.md` is a snapshot, not a second checklist.

## Commit messages

Conventional Commits, focused commits:

```text
fix(classifier): do not route mutating tasks to the read-only review tier
feat(ui): add tier layout templates
docs: refresh the release checklist
chore(release): 1.8.0
```

Do not amend or force-push `main`. Do not modify git config in contribution
scripts. Release actions (tags, `npm publish`, marketplace deployment) are
maintainer-only; see [docs/RELEASE.md](docs/RELEASE.md).

## Pull requests

Use the PR template. A PR is ready when:

1. All four gates pass locally.
2. Every behavior change has a regression test.
3. User-visible changes are documented in both READMEs.
4. No secrets, tokens, or private paths are present.

By contributing you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
