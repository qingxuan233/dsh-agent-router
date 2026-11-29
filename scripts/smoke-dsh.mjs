#!/usr/bin/env node
/**
 * Plugin smoke test with two phases:
 *
 * 1. Activation: imports the packaged entry (`index.js`), applies it to a
 *    minimal ctx, and asserts that the 4 tools and the full RPC surface are
 *    registered. This catches packaging/build breakage that `--dump-config`
 *    alone cannot see.
 * 2. Real DSH composition: creates a throwaway DSH_HOME with a minimal profile
 *    that links this package, runs `dsh --profile smoke --dump-config`, and
 *    asserts the composed config contains the bundle layer and plugin row.
 *
 * Phase 2 skips cleanly when `dsh` is not installed; phase 1 always runs.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Config as RouterConfigSchema, apply } from '../index.js'
import { RPC_ENDPOINTS } from '../lib/rpc-contract.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const isWindows = process.platform === 'win32'
const EXPECTED_TOOLS = ['router_plan', 'router_dispatch', 'router_continue', 'router_status']

async function runActivationSmoke() {
  const tools = new Map()
  const provided = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: () => undefined,
    provide(key, value) { provided.set(key, value) },
    tools: {
      register(definition) { tools.set(definition.name, definition) },
      get(name) { return tools.get(name) },
    },
    systemPrompt: { section() {} },
    agents: { get: () => undefined },
    subagents: {},
  }
  const home = mkdtempSync(join(tmpdir(), 'dsh-agent-router-activation-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    if (!RouterConfigSchema) throw new Error('packaged entry does not export Config')
    apply(ctx, { ledgerFile: join(home, 'state.json') })

    const missingTools = EXPECTED_TOOLS.filter(name => !tools.has(name))
    if (missingTools.length > 0) {
      throw new Error(`activation registered no tool(s): ${missingTools.join(', ')}`)
    }
    const rpc = provided.get('dsh-agent-router')
    if (!rpc) throw new Error('activation did not provide the dsh-agent-router RPC service')
    const missingRpc = RPC_ENDPOINTS.filter(name => typeof rpc[name] !== 'function')
    if (missingRpc.length > 0) {
      throw new Error(`RPC service is missing endpoint(s): ${missingRpc.join(', ')}`)
    }

    // Exercise one read-only RPC end to end so activation is more than registration.
    const plan = await rpc.testPlan({ task: 'Summarize the docs folder' })
    if (!plan || !plan.classification?.tier) {
      throw new Error('testPlan returned no classification after activation')
    }
    return `${EXPECTED_TOOLS.length} tools, ${RPC_ENDPOINTS.length} RPC endpoints`
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
}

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

const activationInfo = await runActivationSmoke()

const dshBin = findDsh()
if (!dshBin && !process.env.DSH_BIN && !isWindows) {
  console.log(`smoke-dsh: OK (activation: ${activationInfo}; config composition SKIPPED: dsh not found on PATH)`)
  process.exit(0)
}

const home = mkdtempSync(join(tmpdir(), 'dsh-agent-router-smoke-'))
const profileDir = join(home, 'profiles', 'smoke')

try {
  mkdirSync(join(profileDir, 'node_modules'), { recursive: true })
  const pluginSpec = process.env.DSH_PLUGIN_SPEC || `link:${root.replace(/\\/g, '/')}`
  const manifest = {
    name: 'dsh-profile-smoke',
    private: true,
    dependencies: { 'dsh-agent-router': pluginSpec },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-agent-router'] } },
  }
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8')
  if (process.env.DSH_PLUGIN_SPEC) {
    // CI installs the packed tarball so the real Loader consumes published files.
    const npmBin = isWindows ? 'npm.cmd' : 'npm'
    const install = spawnSync(npmBin, ['install', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: profileDir,
      env: process.env,
      encoding: 'utf8',
      timeout: 180_000,
    })
    if (install.error) throw install.error
    if (install.status !== 0) {
      console.error(`${install.stdout || ''}${install.stderr || ''}`.trim())
      throw new Error(`npm install ${pluginSpec} failed with status ${install.status}`)
    }
  } else {
    symlinkSync(root, join(profileDir, 'node_modules', 'dsh-agent-router'), isWindows ? 'junction' : 'dir')
  }

  const result = runDumpConfig(home, dshBin)
  const output = `${result.stdout || ''}${result.stderr || ''}`
  const missing = /not recognized as an internal or external command|不是内部或外部命令|command not found|ENOENT/i.test(output)
  if (missing) {
    console.log(`smoke-dsh: OK (activation: ${activationInfo}; config composition SKIPPED: dsh CLI not available)`)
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

  console.log(`smoke-dsh: OK (activation: ${activationInfo}; dsh loaded dsh-agent-router via a temporary profile)`)
} finally {
  rmSync(home, { recursive: true, force: true })
}
