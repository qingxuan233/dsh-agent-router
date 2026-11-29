import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  parseAntigravityOutput,
  parseClaudeOutput,
  parseCodexOutput,
  parseGeminiOutput,
  parseOpencodeOutput,
} from '../lib/cli-runners.js'
import { classifyError } from '../lib/error-classify.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const fixtures = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'cli-outputs.json'), 'utf8'))

function serialize(value) {
  return Array.isArray(value) ? value.map(entry => JSON.stringify(entry)).join('\n') : JSON.stringify(value)
}

const PARSERS = {
  claude: (payload) => parseClaudeOutput(serialize(payload)),
  codex: (payload) => parseCodexOutput(serialize(payload)),
  gemini: (payload) => parseGeminiOutput(serialize(payload)),
  antigravity: (payload) => parseAntigravityOutput(serialize(payload)),
  opencode: (payload) => parseOpencodeOutput(serialize(payload)),
}

test('fixture CLI outputs parse into normalized ok results with session ids', () => {
  for (const [backend, parser] of Object.entries(PARSERS)) {
    const fixture = fixtures[backend]
    assert.ok(fixture, `${backend} fixture is missing`)
    const ok = parser(fixture.ok)
    assert.equal(ok.ok, true, `${backend} ok fixture should parse as ok`)
    assert.ok(ok.sessionId, `${backend} ok fixture should carry a sessionId`)
    assert.ok(ok.text.trim().length > 0, `${backend} ok fixture should carry text`)
    assert.equal(ok.error, null, `${backend} ok fixture should not carry an error`)

    const err = parser(fixture.error)
    assert.equal(err.ok, false, `${backend} error fixture should not parse as ok`)
    assert.ok(err.error, `${backend} error fixture should expose an error message`)
  }
})

test('fixture CLI errors classify into retry/escalation decisions', () => {
  const expected = {
    claude: 'auth',
    codex: 'rate_limit',
    gemini: 'context_overflow',
    antigravity: 'cancelled',
    opencode: 'model_unavailable',
  }
  for (const [backend, parser] of Object.entries(PARSERS)) {
    const parsed = parser(fixtures[backend].error)
    const classification = classifyError(parsed)
    assert.equal(classification.category, expected[backend], `${backend} error category`)
    assert.ok(classification.userHint.length > 0, `${backend} error should carry a user hint`)
  }
  assert.equal(classifyError(PARSERS.claude(fixtures.claude.error)).escalate, false)
  assert.equal(classifyError(PARSERS.antigravity(fixtures.antigravity.error)).cooldown, false)
})
