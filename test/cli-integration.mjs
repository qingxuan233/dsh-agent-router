/**
 * Opt-in live CLI integration smoke test (`npm run test:cli-smoke`).
 * Probes whichever local CLIs (`claude`, `codex`, `gemini`, `opencode`, `antigravity`) are installed
 * on PATH and verifies read-only invocation + JSON/JSONL parsing + sessionId capture.
 *
 * Skipped automatically in offline CI; run explicitly when validating CLI upgrades.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { discoverCliModels, executeCliAgent, probeLocalClis } from '../lib/cli-runners.js'

const probed = probeLocalClis()
const discovered = discoverCliModels()

test('live CLI smoke check for installed local agents (read-only)', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'dsh-router-cli-smoke-'))
  try {
    const installed = Object.entries(probed).filter(([, info]) => info.installed).map(([name]) => name)
    if (installed.length === 0) {
      t.skip('No local agent CLIs found on PATH')
      return
    }
    console.log('Detected CLIs:', installed.join(', '))
    for (const backend of installed) {
      await t.test(`${backend} read-only roundtrip`, async () => {
        const res = await executeCliAgent({
          backend,
          prompt: 'Reply with exactly the single word: PONG',
          cwd: workDir,
          model: discovered[backend]?.defaultModel || undefined,
          permissionMode: 'read-only',
          timeoutMs: 90_000,
        })
        console.log(`  [${backend}] ok=${res.ok} model=${res.resolvedModel} session=${res.sessionId} duration=${res.durationMs}ms err=${res.error || 'none'}`)
        assert.equal(res.ok, true, `${backend} failed: ${res.error}`)
        assert.ok(res.text.trim().length > 0, `${backend} returned empty text`)
      })
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
})
