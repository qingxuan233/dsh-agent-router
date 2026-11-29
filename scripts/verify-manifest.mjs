/**
 * Manifest, exports, locale, artwork, Typert RPC parity, and Config schema verifier
 * for `dsh-agent-router`. Runs cleanly offline in CI and before `npm publish`.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Config as HostConfig } from '../index.js'
import { RPC_ENDPOINTS } from '../lib/rpc-contract.js'
import { TYPERT } from '../lib/typert.host.js'
import { renderClient } from './build-client.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'))

// 1. Validate package.json metadata & exports
const pkg = readJson('package.json')
assert.equal(pkg.name, 'dsh-agent-router')
assert.equal(pkg.type, 'module')
assert.ok(pkg.icon && existsSync(join(root, pkg.icon)), 'package.json icon file must exist')
assert.ok(pkg.dsh?.bundle?.patch && existsSync(join(root, pkg.dsh.bundle.patch)), 'cordis.patch.yml must exist')
assert.ok(pkg.dsh?.client?.platform === 'web', 'dsh.client.platform must be web')
assert.ok(pkg.exports?.['.'], 'exports["."] required')
assert.ok(pkg.exports?.['./client'], 'exports["./client"] required')
assert.ok(pkg.exports?.['./typert'], 'exports["./typert"] required')
assert.ok(pkg.exports?.['./package.json'], 'exports["./package.json"] required')
assert.ok(pkg.exports?.['./icon'], 'exports["./icon"] required')
assert.ok(pkg.dshhub?.schemaVersion === 1, 'dshhub.schemaVersion must be 1 (private registry metadata; DSH does not consume dshhub)')

// 1b. Host compatibility matrix drives CI, doctor, and the README table
const compat = readJson('compatibility.json')
assert.equal(compat.schemaVersion, 1, 'compatibility.json schemaVersion must be 1')
assert.ok(Array.isArray(compat.supportedHosts) && compat.supportedHosts.length > 0, 'compatibility.json needs supportedHosts')
const hostVersions = compat.supportedHosts.map((host) => host.version)
assert.ok(hostVersions.includes(compat.recommendedHost), 'recommendedHost must be listed in supportedHosts')
for (const host of compat.supportedHosts) {
  assert.match(host.version, /^\d+\.\d+\.\d+(?:-[\w.]+)?$/, `invalid host version ${host.version}`)
  assert.ok(['recommended', 'preview', 'legacy'].includes(host.track), `invalid track for ${host.version}`)
  assert.ok(Array.isArray(host.platforms) && host.platforms.length > 0, `platforms required for ${host.version}`)
}
for (const declared of Object.keys(pkg.dsh?.compatibility?.dshReleases || {})) {
  assert.ok(hostVersions.includes(declared.replace(/\+$/, '')), `compatibility.json must list dsh.compatibility host ${declared}`)
}
assert.ok(pkg.files.includes('compatibility.json'), 'compatibility.json must ship in the package')

// 2. Validate files array covers runtime & docs assets
for (const reqFile of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE']) {
  assert.ok(existsSync(join(root, reqFile)), `Missing required file: ${reqFile}`)
}

// 3. Validate locale files & single-image DETAIL docs
for (const loc of ['en', 'zh', 'ja']) {
  const data = readJson(`locale/${loc}.json`)
  assert.ok(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${loc}.json meta.title missing`)
  assert.ok(typeof data.meta?.description === 'string' && data.meta.description.length > 0, `locale/${loc}.json meta.description missing`)
  assert.ok(typeof data.meta?.detail === 'string', `locale/${loc}.json meta.detail missing`)
  const detailPath = join(root, data.meta.detail)
  assert.ok(existsSync(detailPath), `Missing detail file ${data.meta.detail}`)
  const detailText = readFileSync(detailPath, 'utf8').trim()
  const imgMatch = detailText.match(/^!\[[^\]]*\]\(([^)]+)\)$/)
  assert.ok(imgMatch, `${data.meta.detail} must contain only a single Markdown image line`)
  const imgPath = resolve(dirname(detailPath), imgMatch[1])
  assert.ok(existsSync(imgPath), `Missing detail image ${imgMatch[1]}`)
  assert.ok(statSync(imgPath).size < 5 * 1024 * 1024, `Detail image ${imgMatch[1]} exceeds 5 MiB limit`)
}

// 4. Validate icon.svg conforms to DSH 36x36 guidelines
const iconSvg = readFileSync(join(root, 'icon.svg'), 'utf8')
assert.ok(iconSvg.includes('viewBox="0 0 36 36"'), 'icon.svg should use viewBox="0 0 36 36"')
assert.ok(!/<script|<foreignObject|<style/i.test(iconSvg), 'icon.svg must stay self-contained without script/style/foreignObject')

// 5. Validate Config Standard Schema + Schemastery symbol
assert.equal(HostConfig[Symbol.for('schemastery')], true, 'HostConfig must carry Symbol.for("schemastery")')
assert.equal(HostConfig.type, 'object')
const validRes = HostConfig['~standard'].validate({})
assert.ok(!validRes.issues && validRes.value, 'HostConfig must accept empty config {}')
const invalidRes = HostConfig['~standard'].validate({ cooldownMs: 5 })
assert.ok(Array.isArray(invalidRes.issues) && invalidRes.issues.length > 0, 'HostConfig must reject invalid cooldownMs')

// 6. Validate Typert host and client both derive from the shared RPC contract
const clientJs = readFileSync(join(root, 'client.js'), 'utf8')
assert.equal(
  clientJs.replace(/\r\n/g, '\n'),
  renderClient().replace(/\r\n/g, '\n'),
  'client.js is out of date; run `npm run build:client`',
)
const hostMethods = TYPERT.invocations.map(i => i.method).sort()
assert.deepEqual(hostMethods, [...RPC_ENDPOINTS].sort(), 'Host TYPERT invocations must match lib/rpc-contract.js')
const inlinedContract = clientJs.match(/const RPC_ENDPOINTS = Object\.freeze\(\[([^\]]+)\]/)
assert.ok(inlinedContract, 'client.js must inline lib/rpc-contract.js')
const inlinedMethods = [...inlinedContract[1].matchAll(/'([^']+)'/g)].map(m => m[1]).sort()
assert.deepEqual(inlinedMethods, hostMethods, 'client.js RPC endpoints must match lib/rpc-contract.js')
assert.ok(
  /descriptorsFor\(PACKAGE,\s*RPC_ENDPOINTS\)/.test(clientJs),
  'client.js must derive descriptors from RPC_ENDPOINTS',
)

// 7. Syntax check all JS/MJS sources
const libFiles = readdirSync(join(root, 'lib'), { recursive: true })
  .map((entry) => String(entry))
  .filter((entry) => entry.endsWith('.js'))
  .map((entry) => join('lib', entry))
for (const file of [
  'index.js',
  'client.js',
  ...libFiles,
  'scripts/build-client.mjs',
  'scripts/generate-market-index.mjs',
  'scripts/profile-maintenance.mjs',
  'scripts/doctor-install.mjs',
  'scripts/smoke-dsh.mjs',
  'scripts/eval-routing.mjs',
  'scripts/run-tests.mjs',
  'scripts/verify-manifest.mjs',
  'scripts/verify-release.mjs',
  ...readdirSync(join(root, 'test'))
    .filter((entry) => entry.endsWith('.mjs'))
    .map((entry) => join('test', entry)),
]) {
  execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'inherit' })
}

console.log(`verify-manifest: OK (${pkg.name}@${pkg.version}, ${hostMethods.length} RPC endpoints, locales & assets verified)`)
