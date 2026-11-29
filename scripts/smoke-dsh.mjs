#!/usr/bin/env node
/**
 * Real DSH load smoke test.
 *
 * Creates a throwaway DSH_HOME with a minimal profile that links this package,
 * then runs `dsh --profile smoke --dump-config` and asserts that the composed
 * config contains the dsh-agent-router bundle layer and plugin row.
 *
 * Skips cleanly when `dsh` is not installed, so it is safe to run locally and
 * in environments without a DSH CLI.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isWindows = process.platform === 'win32'

function findDsh() {
  if (process.env.DSH_BIN) return process.env.DSH_BIN
  const pathValue = process.env.PATH || process.env.Path || ''
  const extensions = isWindows ? ['.cmd', '.exe', ''] : ['']
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue
    for (const ext of extensions) {
      const candidate = join(dir, `dsh${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function runDumpConfig(home, dshBin) {
  const args = ['--profile', 'smoke', '--dump-config']
  const env = { ...process.env, DSH_HOME: home }
  if (isWindows) {
    const command = process.env.DSH_BIN ? `"${process.env.DSH_BIN}"` : 'dsh'
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `${command} ${args.join(' ')}`], {
      env,
      encoding: 'utf8',
      timeout: 180_000,
    })
  }
  return spawnSync(dshBin || 'dsh', args, { env, encoding: 'utf8', timeout: 180_000 })
}

const dshBin = findDsh()
if (!dshBin && !process.env.DSH_BIN) {
  // On Windows `dsh` may be an npm shim that still resolves through cmd.exe.
  if (!isWindows) {
    console.log('smoke-dsh: SKIP (dsh not found on PATH)')
    process.exit(0)
  }
}

const home = mkdtempSync(join(tmpdir(), 'dsh-agent-router-smoke-'))
const profileDir = join(home, 'profiles', 'smoke')

try {
  mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
  const manifest = {
    name: 'dsh-profile-smoke',
    private: true,
    dependencies: { 'dsh-agent-router': `link:${root.replace(/\\/g, '/')}` },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-agent-router'] } },
  }
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8')
  symlinkSync(root, join(profileDir, 'node_modules', 'dsh-agent-router'), isWindows ? 'junction' : 'dir')

  const result = runDumpConfig(home, dshBin)
  const output = `${result.stdout || ''}${result.stderr || ''}`
  const missing = /not recognized as an internal or external command|不是内部或外部命令|command not found|ENOENT/i.test(output)
  if (missing) {
    console.log('smoke-dsh: SKIP (dsh CLI not available)')
    process.exit(0)
  }
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error(output.trim())
    throw new Error(`dsh --dump-config exited with status ${result.status}`)
  }

  const required = [
    ['bundle layer', '# == dsh-agent-router'],
    ['plugin row id', '- id: agent-router'],
    ['plugin row name', 'name: dsh-agent-router'],
  ]
  for (const [label, marker] of required) {
    if (!output.includes(marker)) {
      throw new Error(`dump-config output is missing ${label}: ${marker}`)
    }
  }

  console.log('smoke-dsh: OK (dsh loaded dsh-agent-router via a temporary profile)')
} finally {
  rmSync(home, { recursive: true, force: true })
}
