# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 1.8.x | Yes |
| < 1.8 | No (upgrade to the latest 1.8.x release) |

Security fixes are shipped in the newest patch release of the supported minor.

## Reporting a vulnerability

**Do not open a public issue for a vulnerability.**

Use GitHub's private flow:

1. Open <https://github.com/qingxuan233/dsh-agent-router/security/advisories/new>.
2. Include the affected version, a minimal reproduction, impact, and any
   suggested fix.
3. Remove API keys, tokens, and personal data from logs and config snippets.

You can expect an initial acknowledgement on a best-effort basis, usually
within seven days. Please allow time for a fix before public disclosure.

## Scope

In scope:

- The Host plugin (`index.js`, `lib/`), the browser bundle (`client.js`), the
  Config schema, migration/normalization, RPC surface, and packaging.
- Command construction and argument handling for local agent CLIs.
- Handling of configuration and ledger files.

Out of scope:

- Vulnerabilities in DSH itself, in the agent CLIs (Claude Code, Codex, Gemini,
  OpenCode, Antigravity), or in model providers.
- Misconfiguration such as exposing a local model server to the network.
- Social engineering or physical access.

## Security model

- The plugin does not proxy model requests and does not store API keys.
- CLI discovery reads command availability and default model names; it never
  reads or uploads credentials.
- Local model detection is string-based (provider id/name/baseURL) and performs
  no network probing.
- The ledger is written to `~/.dsh/agent-router/state.json` (override with
  `ledgerFile`) and contains run state, cooldowns, and aggregate metrics only.
- All execution happens on the user's machine; there is no telemetry.
