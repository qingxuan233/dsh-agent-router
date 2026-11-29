import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { applyMountRepair, inspectMount, removeManualInserts } from '../lib/profile-mount.js'

const PLUGIN = 'dsh-agent-router'

const MANUAL_PATCH = [
  '# profile patch',
  '',
  '- id: agent-router',
  '  config:',
  '    cooldownMs: 120000',
  '',
  '- insert:',
  '    - id: agent-router',
  "      name: 'dsh-agent-router'",
  '      inject: [tools, systemPrompt, subagents, agents]',
  '',
].join('\n')

function makeHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-agent-router-mount-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

function createProfile(home, name, { dependency = '^1.9.0', bundles = [], patch = null } = {}) {
  const dir = join(home, 'profiles', name)
  mkdirSync(dir, { recursive: true })
  const pkg = { name: `dsh-profile-${name}`, private: true }
  if (dependency) pkg.dependencies = { [PLUGIN]: dependency }
  if (bundles) pkg.dsh = { profile: { bundles } }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  if (patch !== null) writeFileSync(join(dir, 'cordis.patch.yml'), patch, 'utf8')
  return dir
}

test('bundle install only is reported as ok with no issues', (t) => {
  const home = makeHome(t)
  createProfile(home, 'demo', { bundles: [PLUGIN] })

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'ok')
  assert.equal(inspection.profile, 'demo')
  assert.equal(inspection.bundleRegistered, true)
  assert.equal(inspection.dependency, '^1.9.0')
  assert.deepEqual(inspection.manualInserts, [])
  assert.deepEqual(inspection.issues, [])
  assert.deepEqual(inspection.guidance, [])
})

test('manual insert only is reported as manual with issue and guidance', (t) => {
  const home = makeHome(t)
  createProfile(home, 'demo', { bundles: [], patch: MANUAL_PATCH })

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'manual')
  assert.equal(inspection.bundleRegistered, false)
  assert.equal(inspection.manualInserts.length, 1)
  assert.equal(inspection.manualInserts[0].line, 7)
  assert.equal(inspection.issues.some(issue => issue.code === 'manual-mount'), true)
  assert.ok(inspection.guidance.some(line => line.includes('profile-maintenance.mjs repair')))
})

test('bundle registration plus manual insert is reported as duplicate', (t) => {
  const home = makeHome(t)
  createProfile(home, 'demo', { bundles: [PLUGIN], patch: MANUAL_PATCH })

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'duplicate')
  assert.equal(inspection.bundleRegistered, true)
  assert.equal(inspection.issues.some(issue => issue.code === 'duplicate-mount'), true)
})

test('manual insert in the home-level patch is detected', (t) => {
  const home = makeHome(t)
  createProfile(home, 'demo', { bundles: [] })
  const homePatch = join(home, 'cordis.patch.yml')
  writeFileSync(homePatch, MANUAL_PATCH, 'utf8')

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'manual')
  assert.equal(inspection.manualInserts.length, 1)
  assert.equal(inspection.manualInserts[0].file, homePatch)
  assert.equal(inspection.issues.some(issue => issue.code === 'manual-mount'), true)
})

test('removeManualInserts keeps the config row, comments, blank lines, CRLF, and other inserts', () => {
  const otherInsert = ['- insert:', '    - id: other-bundle', "      name: 'other-plugin'", ''].join('\r\n')
  const text = [
    '# keep this comment',
    '',
    '- id: agent-router',
    '  config:',
    '    cooldownMs: 5000',
    '',
    '- insert:',
    "    - id: agent-router",
    "      name: 'dsh-agent-router'",
    '      inject: [tools]',
    '',
    '- id: another-row',
    '  config: {}',
    '',
    otherInsert,
  ].join('\r\n')
  const expected = [
    '# keep this comment',
    '',
    '- id: agent-router',
    '  config:',
    '    cooldownMs: 5000',
    '',
    '- id: another-row',
    '  config: {}',
    '',
    otherInsert,
  ].join('\r\n')

  const crlf = removeManualInserts(text, PLUGIN)
  assert.equal(crlf.text, expected)
  assert.deepEqual(crlf.removed, [{ startLine: 7, endLine: 11 }])
  assert.ok(crlf.text.includes('\r\n'))
  assert.equal(/[^\r]\n/.test(crlf.text), false)
  assert.ok(crlf.text.includes("- insert:\r\n    - id: other-bundle"))

  const lf = removeManualInserts(text.replace(/\r\n/g, '\n'), PLUGIN)
  assert.equal(lf.text, expected.replace(/\r\n/g, '\n'))
  assert.deepEqual(lf.removed, [{ startLine: 7, endLine: 11 }])
})

test('applyMountRepair on duplicate removes the insert, keeps the bundle entry, and backs up originals', (t) => {
  const home = makeHome(t)
  const profileDir = createProfile(home, 'demo', { bundles: [PLUGIN], patch: MANUAL_PATCH })
  const patchFile = join(profileDir, 'cordis.patch.yml')
  const packageFile = join(profileDir, 'package.json')
  const originalPatch = readFileSync(patchFile, 'utf8')
  const originalPackage = readFileSync(packageFile, 'utf8')

  const inspection = inspectMount({ home, argv: [] })
  assert.equal(inspection.state, 'duplicate')

  const result = applyMountRepair(inspection, { now: new Date(2026, 10, 29, 12, 34, 56) })

  assert.equal(result.ok, true)
  assert.deepEqual(result.changed.sort(), [patchFile].sort())
  assert.equal(result.restartRequired, true)
  assert.ok(result.backupDir.includes('agent-router-mount-20261129-123456'))
  assert.ok(existsSync(result.backupDir))
  assert.equal(readFileSync(join(result.backupDir, 'profile-cordis.patch.yml'), 'utf8'), originalPatch)
  assert.equal(existsSync(join(result.backupDir, 'profile-package.json')), false)

  const repairedPatch = readFileSync(patchFile, 'utf8')
  assert.ok(repairedPatch.includes('- id: agent-router'))
  assert.ok(repairedPatch.includes('cooldownMs: 120000'))
  assert.ok(!repairedPatch.includes('- insert:'))
  assert.ok(!repairedPatch.includes('dsh-agent-router'))

  const repairedPackage = JSON.parse(readFileSync(packageFile, 'utf8'))
  assert.deepEqual(repairedPackage.dsh.profile.bundles, [PLUGIN])
  assert.equal(readFileSync(packageFile, 'utf8'), originalPackage)

  const after = inspectMount({ home, argv: [] })
  assert.equal(after.state, 'ok')
  assert.deepEqual(after.issues, [])

  const second = applyMountRepair(after, { now: new Date(2026, 10, 29, 12, 34, 56) })
  assert.equal(second.ok, true)
  assert.deepEqual(second.changed, [])
})

test('applyMountRepair on a manual mount appends the bundle entry', (t) => {
  const home = makeHome(t)
  const profileDir = createProfile(home, 'demo', { bundles: [], patch: MANUAL_PATCH })
  const packageFile = join(profileDir, 'package.json')

  const inspection = inspectMount({ home, argv: [] })
  assert.equal(inspection.state, 'manual')

  const result = applyMountRepair(inspection, { now: new Date(2026, 10, 29, 1, 2, 3) })

  assert.equal(result.ok, true)
  assert.ok(result.changed.includes(packageFile))
  assert.ok(result.changed.includes(join(profileDir, 'cordis.patch.yml')))
  assert.deepEqual(JSON.parse(readFileSync(packageFile, 'utf8')).dsh.profile.bundles, [PLUGIN])
  assert.equal(inspectMount({ home, argv: [] }).state, 'ok')
})

test('applyMountRepair refuses to edit when the dependency is missing', (t) => {
  const home = makeHome(t)
  const profileDir = createProfile(home, 'demo', { dependency: null, bundles: [], patch: MANUAL_PATCH })
  const patchFile = join(profileDir, 'cordis.patch.yml')
  const packageFile = join(profileDir, 'package.json')
  const beforePatch = readFileSync(patchFile, 'utf8')
  const beforePackage = readFileSync(packageFile, 'utf8')

  const inspection = inspectMount({ home, argv: ['--profile', 'demo'] })
  assert.equal(inspection.state, 'manual')
  assert.equal(inspection.dependency, null)
  assert.equal(inspection.issues.some(issue => issue.code === 'missing-dependency'), true)

  const result = applyMountRepair(inspection)

  assert.equal(result.ok, false)
  assert.deepEqual(result.changed, [])
  assert.equal(result.backupDir, null)
  assert.ok(result.guidance.length > 0)
  assert.equal(readFileSync(patchFile, 'utf8'), beforePatch)
  assert.equal(readFileSync(packageFile, 'utf8'), beforePackage)
})

test('two profiles depending on the plugin produce an ambiguous-profile result', (t) => {
  const home = makeHome(t)
  createProfile(home, 'alpha', { bundles: [PLUGIN] })
  createProfile(home, 'beta', { bundles: [PLUGIN] })

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'unknown')
  assert.equal(inspection.profile, null)
  assert.equal(inspection.issues.some(issue => issue.code === 'ambiguous-profile'), true)
  assert.ok(inspection.guidance.some(line => line.includes('--profile')))
})

test('an empty DSH home is unknown without issue spam', (t) => {
  const home = makeHome(t)

  const inspection = inspectMount({ home, argv: [] })

  assert.equal(inspection.state, 'unknown')
  assert.equal(inspection.profile, null)
  assert.deepEqual(inspection.issues, [])
  assert.ok(inspection.reason)
})
