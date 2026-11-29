/**
 * Single entry point for the test suite.
 *
 * Every `test/*.test.mjs` file runs in its own Node process so one suite cannot
 * leak state into the next, and each suite is bounded by a timeout so a hung
 * test cannot stall CI. Real-CLI integration (`test/cli-integration.mjs`) stays
 * out of this list because it depends on locally installed agents.
 */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SUITE_TIMEOUT_MS = Number(process.env.DSH_TEST_SUITE_TIMEOUT_MS || 10 * 60 * 1000)

const argv = process.argv.slice(2)
const coverage = argv.includes('--coverage')
const explicit = argv.filter((arg) => arg.endsWith('.mjs'))

const files = explicit.length
  ? explicit
  : readdirSync(join(root, 'test'))
      .filter((name) => name.endsWith('.test.mjs'))
      .sort()
      .map((name) => join('test', name))

if (files.length === 0) {
  console.error('run-tests: no test files found')
  process.exit(1)
}

const failed = []
for (const file of files) {
  const args = ['--test', '--test-isolation=none']
  if (coverage) args.push('--experimental-test-coverage')
  args.push(file)

  const started = Date.now()
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: 'inherit',
    timeout: SUITE_TIMEOUT_MS,
  })
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)

  if (result.error?.code === 'ETIMEDOUT') {
    failed.push({ file, reason: `timed out after ${SUITE_TIMEOUT_MS}ms` })
    console.error(`run-tests: FAIL ${file} (timeout ${elapsed}s)`)
  } else if (result.status !== 0) {
    failed.push({ file, reason: `exit code ${result.status ?? result.signal}` })
    console.error(`run-tests: FAIL ${file} (${elapsed}s)`)
  } else {
    console.log(`run-tests: ok ${file} (${elapsed}s)`)
  }
}

if (failed.length > 0) {
  console.error(`\nrun-tests: ${failed.length}/${files.length} suite(s) failed`)
  for (const { file, reason } of failed) console.error(`  - ${file}: ${reason}`)
  process.exit(1)
}

console.log(`\nrun-tests: ${files.length}/${files.length} suite(s) passed`)
