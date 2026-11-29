#!/usr/bin/env node
/**
 * Local release gate for `dsh-agent-router`.
 *
 * Validates, without any network access or publishing:
 * - package metadata and SemVer
 * - the committed `market/index.json` (format 1) against `package.json`
 * - icon presence, size, and reference
 * - the `npm pack --dry-run` file list, tarball name, and size
 *
 * Run `npm run market:index` before this check after changing the version.
 *
 * @module scripts/verify-release
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { compareSemver } from './generate-market-index.mjs'
import { parsePackOutput } from './pack-output.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'))

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const ICON_LIMIT = 32 * 1024
const TARBALL_LIMIT = 5 * 1024 * 1024
const ICON_EXTENSIONS = ['.svg', '.png', '.jpg', '.jpeg', '.webp']

// 1. Package metadata
const pkg = readJson('package.json')
assert.equal(typeof pkg.name, 'string', 'package.json name is required')
assert.match(pkg.version, SEMVER, 'package.json version must be valid SemVer')
assert.ok(typeof pkg.description === 'string' && pkg.description.length > 0, 'description is required')
assert.equal(pkg.license, 'MIT', 'license must be MIT')
assert.ok(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, 'engines.dsh is required')
assert.ok(Array.isArray(pkg.files) && pkg.files.includes('lib/**/*.js'), 'files must ship lib/**/*.js')
const releases = pkg.dsh?.compatibility?.dshReleases
assert.ok(releases && Object.keys(releases).length > 0, 'dsh.compatibility.dshReleases must be declared')

// 2. Localized metadata used by the market index
const en = readJson('locale/en.json').meta
assert.ok(en.title && en.description, 'locale/en.json meta.title/description are required')

// 3. Market index structure and parity with package.json
const indexPath = join(root, 'market/index.json')
assert.ok(existsSync(indexPath), 'market/index.json is missing; run `npm run market:index`')
const index = readJson('market/index.json')
assert.equal(index.format, 1, 'market index format must be 1')
assert.ok(index.title?.en, 'market index title.en is required')
assert.ok(Array.isArray(index.plugins) && index.plugins.length > 0, 'market index needs at least one plugin')

const matches = index.plugins.filter(plugin => plugin?.name === pkg.name)
assert.equal(matches.length, 1, `market index must list ${pkg.name} exactly once`)
const plugin = matches[0]
assert.equal(plugin.title?.en, en.title, 'market plugin title.en must match locale/en.json')
assert.equal(plugin.description?.en, en.description, 'market plugin description.en must match locale/en.json')
assert.equal(plugin.homepage, pkg.homepage, 'market homepage must match package.json')
const repositoryUrl = String(pkg.repository?.url || '').replace(/^git\+/, '').replace(/\.git$/, '')
assert.equal(plugin.repository?.url, repositoryUrl, 'market repository.url must match package.json')

// 4. Icon reference and limits
assert.ok(typeof plugin.icon === 'string' && plugin.icon.length > 0, 'market plugin icon is required')
assert.ok(!/^data:/.test(plugin.icon), 'use a separate icon file so the index stays small')
const iconPath = resolve(dirname(indexPath), plugin.icon)
assert.ok(existsSync(iconPath), `market icon not found: ${plugin.icon}`)
assert.ok(ICON_EXTENSIONS.includes(iconPath.slice(iconPath.lastIndexOf('.')).toLowerCase()), 'unsupported icon extension')
assert.ok(statSync(iconPath).size <= ICON_LIMIT, `market icon exceeds 32 KiB: ${plugin.icon}`)

// 5. Version list: unique SemVer, npm sources, current version present and newest
assert.ok(Array.isArray(plugin.versions) && plugin.versions.length > 0, 'market plugin versions are required')
const seen = new Set()
for (const version of plugin.versions) {
  assert.match(version.version, SEMVER, `invalid market version: ${version.version}`)
  assert.ok(!seen.has(version.version), `duplicate market version: ${version.version}`)
  seen.add(version.version)
  assert.ok(Number.isInteger(version.publishTimestamp) && version.publishTimestamp > 0, `publishTimestamp required for ${version.version}`)
  assert.equal(version.source?.type, 'npm', `only npm sources are supported for ${version.version}`)
}
const newest = [...plugin.versions].sort((a, b) => compareSemver(b.version, a.version))[0].version
assert.equal(newest, pkg.version, `market index newest version (${newest}) must equal package.json (${pkg.version})`)
const current = plugin.versions.find(version => version.version === pkg.version)
assert.equal(current.engines?.dsh, pkg.engines.dsh, 'current market version engines.dsh must match package.json')

// 6. Packaging: dry-run the real tarball contents
const rawPack = execSync('npm pack --dry-run --json', { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const pack = parsePackOutput(rawPack)
assert.equal(pack.length, 1, 'npm pack must produce exactly one tarball')
const tarball = pack[0]
assert.ok(tarball.filename.includes(pkg.version), `tarball filename must include ${pkg.version}`)
assert.ok(tarball.size > 0 && tarball.size <= TARBALL_LIMIT, `tarball size out of range: ${tarball.size}`)
const packed = new Set(tarball.files.map(file => file.path.replace(/\\/g, '/')))
const packagedScripts = new Set(['scripts/profile-maintenance.mjs', 'scripts/doctor-install.mjs'])

for (const required of [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'icon.svg',
  'LICENSE',
  'lib/plugin.js',
  'lib/job-runner.js',
  'lib/rpc-contract.js',
  'lib/typert.host.js',
  'scripts/profile-maintenance.mjs',
  'locale/en.json',
  'locale/zh.json',
  'package.json',
]) {
  assert.ok(packed.has(required), `tarball is missing required file: ${required}`)
}
for (const file of packed) {
  assert.ok(!file.startsWith('test/'), `tarball must not ship test files: ${file}`)
  assert.ok(
    !file.startsWith('scripts/') || packagedScripts.has(file),
    `tarball must not ship build scripts: ${file}`,
  )
  assert.ok(!file.startsWith('market/'), `tarball must not ship the market index: ${file}`)
  assert.ok(!file.startsWith('.github/'), `tarball must not ship CI config: ${file}`)
}

console.log(
  `verify-release: OK (${pkg.name}@${pkg.version}, ${plugin.versions.length} market version(s), tarball ${(tarball.size / 1024).toFixed(1)} KiB, ${packed.size} files)`,
)
