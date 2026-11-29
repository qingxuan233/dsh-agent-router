/**
 * Regression guard for prompt-prefix stability: the system-prompt section and
 * tool descriptors must stay byte-identical across repeated reads and routing
 * operations. A drifting prefix invalidates provider prompt caches and can
 * break multi-turn sessions, so this is checked with a content hash.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function toolSnapshot(registered) {
  return [...registered.values()]
    .map((tool) => JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      schema: tool.output?.schema,
    }))
    .sort()
    .join('\n')
}

test('system prompt and tool descriptors stay stable across reads and plans', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-router-prefix-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const registered = new Map()
  const sections = []
  const ctx = {
    logger: { info() {}, warn() {} },
    get: () => undefined,
    tools: {
      register(def) { registered.set(def.name, def); return () => registered.delete(def.name) },
      get(name) { return registered.get(name) },
    },
    systemPrompt: {
      section(sec) { sections.push(sec) },
      getSectionOrder: () => 2800,
    },
    agents: { get: () => undefined },
    subagents: {},
  }

  apply(ctx, { ledgerFile: join(dir, 'state.json'), preferBackend: 'dsh' })

  const prompt = sections.find((section) => section.name === 'tool:agent_router')
  assert.ok(prompt, 'router system prompt section must be registered')
  const readPrompt = () => prompt.text({ scope: undefined })

  const firstPrompt = readPrompt()
  const firstTools = sha256(toolSnapshot(registered))
  assert.ok(firstPrompt.length > 0)
  assert.equal(sha256(firstPrompt), sha256(readPrompt()), 'prompt text must be deterministic')

  const agent = { id: 'lead-1', cwd: dir, session: { id: 'sess-prefix' } }
  const signal = new AbortController().signal
  const plan = registered.get('router_plan')
  assert.ok(plan)
  await plan.execute({ task: 'Summarize the README files' }, { agent, signal })
  await plan.execute({ task: 'Refactor the parser and run all tests' }, { agent, signal })
  await registered.get('router_status').execute({}, { agent, signal })

  assert.equal(sha256(readPrompt()), sha256(firstPrompt), 'prompt text must not drift after operations')
  assert.equal(sha256(toolSnapshot(registered)), firstTools, 'tool descriptors must not drift after operations')
  assert.ok(!/rt-[0-9a-f]{8}/.test(firstPrompt), 'prompt must not embed per-run identifiers')
})
