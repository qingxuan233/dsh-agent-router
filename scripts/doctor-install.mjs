#!/usr/bin/env node
/**
 * Install-layer doctor for `dsh-agent-router`.
 *
 * Verifies the published manifest only: it never imports the plugin, activates
 * DSH, or touches the network. Use `--json` for machine-readable output.
 *
 * Usage:
 *   node scripts/doctor-install.mjs [--json] [--package <dir>] [--profile <name>]
 *
 * `--package` points at an extracted or installed copy (default: this repo).
 * `--profile` additionally inspects how the plugin is mounted in that profile.
 *
 * @module scripts/doctor-install
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { inspectMount } from '../lib/profile-mount.js'

const REQUIRED_FILES = ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE']
const REQUIRED_EXPORTS = ['.', './client', './typert', './package.json', './icon']

function parseArgs(argv) {
  const result = { json: false, packageDir: null, profile: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') result.json = true
    else if (arg === '--package') result.packageDir = argv[++i] || null
    else if (arg.startsWith('--package=')) result.packageDir = arg.slice('--package='.length) || null
    else if (arg === '--profile') result.profile = argv[++i] || null
    else if (arg.startsWith('--profile=')) result.profile = arg.slice('--profile='.length) || null
  }
  return result
}

function collectChecks(pkgDir, profile) {
  const checks = []
  const add = (id, status, message) => checks.push({ id, status, message })

  let pkg
  try {
    pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  } catch (error) {
    add('manifest', 'error', `package.json is unreadable: ${error instanceof Error ? error.message : String(error)}`)
    return checks
  }

  if (pkg.name !== 'dsh-agent-router') {
    add('identity', 'error', `package name must be "dsh-agent-router", got "${pkg.name}"`)
  } else {
    add('identity', 'ok', `${pkg.name}@${pkg.version}`)
  }
  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(pkg.version)) {
    add('version', 'error', `invalid version "${pkg.version}"`)
  } else {
    add('version', 'ok', pkg.version)
  }

  let exportErrors = 0
  for (const entry of REQUIRED_EXPORTS) {
    const target = pkg.exports?.[entry]
    if (typeof target !== 'string') {
      add(`exports:${entry}`, 'error', `missing exports["${entry}"]`)
      exportErrors += 1
    } else if (!existsSync(join(pkgDir, target))) {
      add(`exports:${entry}`, 'error', `exports["${entry}"] points at missing file ${target}`)
      exportErrors += 1
    }
  }
  if (exportErrors === 0) add('exports', 'ok', `${REQUIRED_EXPORTS.length} entry points resolve`)

  for (const file of REQUIRED_FILES) {
    if (!existsSync(join(pkgDir, file))) add(`file:${file}`, 'error', `missing required file ${file}`)
  }
  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    add('files', 'error', 'package.json "files" whitelist is empty')
  } else {
    const missingPatterns = ['lib/**/*.js', 'locale/*.json', 'README.md'].filter((pattern) => !pkg.files.includes(pattern))
    if (missingPatterns.length > 0) {
      add('files', 'warn', `files whitelist is missing: ${missingPatterns.join(', ')}`)
    } else {
      add('files', 'ok', `${pkg.files.length} patterns`)
    }
    for (const required of ['scripts/profile-maintenance.mjs', 'scripts/doctor-install.mjs']) {
      if (!pkg.files.includes(required)) add(`files:${required}`, 'warn', `${required} is not shipped`)
    }
  }

  const patch = pkg.dsh?.bundle?.patch
  if (typeof patch !== 'string' || !existsSync(join(pkgDir, patch))) {
    add('dsh:bundle', 'error', 'dsh.bundle.patch is missing or does not exist')
  } else {
    add('dsh:bundle', 'ok', patch)
  }
  if (pkg.dsh?.client?.platform !== 'web') {
    add('dsh:client', 'error', 'dsh.client.platform must be "web"')
  } else {
    add('dsh:client', 'ok', 'platform=web')
  }

  const engines = pkg.engines || {}
  if (!engines.node) add('engines:node', 'warn', 'engines.node is not declared')
  if (!engines.dsh) add('engines:dsh', 'warn', 'engines.dsh is not declared')

  try {
    const compat = JSON.parse(readFileSync(join(pkgDir, 'compatibility.json'), 'utf8'))
    const hosts = (compat.supportedHosts || []).map((host) => host.version)
    if (!hosts.includes(compat.recommendedHost)) {
      add('compatibility', 'error', 'recommendedHost is not listed in supportedHosts')
    } else {
      add('compatibility', 'ok', `recommendedHost ${compat.recommendedHost}; supported ${hosts.join(', ')}`)
    }
  } catch {
    add('compatibility', 'warn', 'compatibility.json is missing or unreadable')
  }

  if (pkg.icon && !existsSync(join(pkgDir, pkg.icon))) {
    add('icon', 'error', `icon ${pkg.icon} does not exist`)
  }

  if (profile) {
    const mount = inspectMount({ home: process.env.DSH_HOME, argv: ['--profile', profile] })
    const status = mount.state === 'ok' ? 'ok' : mount.state === 'unknown' ? 'warn' : 'error'
    add('mount', status, `profile "${profile}" mount state: ${mount.state}`)
    for (const issue of mount.issues || []) add(`mount:${issue.code}`, 'error', issue.message)
    for (const line of mount.guidance || []) add('mount:guidance', 'warn', line)
  }

  return checks
}

function main() {
  const { json, packageDir, profile } = parseArgs(process.argv.slice(2))
  const pkgDir = resolve(packageDir || join(dirname(fileURLToPath(import.meta.url)), '..'))

  const checks = collectChecks(pkgDir, profile)
  const errors = checks.filter((check) => check.status === 'error')
  const warnings = checks.filter((check) => check.status === 'warn')

  if (json) {
    console.log(JSON.stringify({
      ok: errors.length === 0,
      packageDir: pkgDir,
      errors: errors.length,
      warnings: warnings.length,
      checks,
    }, null, 2))
  } else {
    console.log(`install doctor: ${pkgDir}`)
    for (const check of checks) {
      console.log(`${check.status.padEnd(5)} ${check.id}: ${check.message}`)
    }
    console.log(`\n${errors.length} error(s), ${warnings.length} warning(s)`)
  }

  process.exit(errors.length === 0 ? 0 : 1)
}

main()
