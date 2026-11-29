#!/usr/bin/env node
/**
 * Profile maintenance helper for `dsh-agent-router`.
 *
 * Subcommands:
 *   check     Print how the plugin is mounted (read-only).
 *   repair    Remove hand-written `- insert:` blocks, ensure the standard
 *             bundle entry, and back up every changed file.
 *   install   Run `pnpm add <spec>` in the profile directory, then ensure
 *             `dsh-agent-router` is listed in `dsh.profile.bundles`.
 *   uninstall Remove the bundle entry and run `pnpm remove dsh-agent-router`.
 *             Refuses when a manual insert remains.
 *
 * All subcommands accept `--profile <name>` and honor `DSH_HOME`.
 * No external dependencies. Never reads network resources.
 *
 * @module scripts/profile-maintenance
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { applyMountRepair, inspectMount } from '../lib/profile-mount.js'

const PLUGIN_NAME = 'dsh-agent-router'
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

function parseArgs(argv) {
  const result = { command: null, profile: null, spec: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!result.command && !arg.startsWith('-')) {
      result.command = arg
      continue
    }
    if (arg === '--profile') {
      result.profile = argv[i + 1] || null
      i += 1
    } else if (arg.startsWith('--profile=')) {
      result.profile = arg.slice('--profile='.length) || null
    } else if (arg === '--spec') {
      result.spec = argv[i + 1] || null
      i += 1
    } else if (arg.startsWith('--spec=')) {
      result.spec = arg.slice('--spec='.length) || null
    }
  }
  return result
}

function argvFor(profile) {
  return profile ? ['--profile', profile] : []
}

function printInspection(inspection) {
  console.log(`state: ${inspection.state}`)
  console.log(`profile: ${inspection.profile || '(none)'}`)
  console.log(`profileDir: ${inspection.profileDir || '(none)'}`)
  console.log(`dependency: ${inspection.dependency || '(missing)'}`)
  console.log(`bundleRegistered: ${inspection.bundleRegistered}`)
  if (inspection.reason) console.log(`reason: ${inspection.reason}`)
  console.log(`files: profilePatch=${inspection.files?.profilePatch || '(none)'} homePatch=${inspection.files?.homePatch || '(none)'} profilePackage=${inspection.files?.profilePackage || '(none)'}`)
  if (inspection.manualInserts.length > 0) {
    console.log('manual inserts:')
    for (const insert of inspection.manualInserts) console.log(`  - ${insert.file}:${insert.line}`)
  }
  if (inspection.issues.length > 0) {
    console.log('issues:')
    for (const issue of inspection.issues) {
      console.log(`  - [${issue.code}] ${issue.message}${issue.file ? ` (${issue.file})` : ''}`)
    }
  }
  if (inspection.guidance.length > 0) {
    console.log('guidance:')
    for (const line of inspection.guidance) console.log(`  - ${line}`)
  }
}

function runPnpm(args, cwd) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(PNPM, args, {
        cwd,
        stdio: 'inherit',
        // Node >= 20 on Windows refuses to spawn .cmd shims without a shell.
        shell: process.platform === 'win32',
      })
    } catch (error) {
      reject(error)
      return
    }
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? 1))
  })
}

function ensureBundleEntry(packageFile) {
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8'))
  if (!pkg.dsh || typeof pkg.dsh !== 'object') pkg.dsh = {}
  if (!pkg.dsh.profile || typeof pkg.dsh.profile !== 'object') pkg.dsh.profile = {}
  if (!Array.isArray(pkg.dsh.profile.bundles)) pkg.dsh.profile.bundles = []
  if (pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) return false
  pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  return true
}

function removeBundleEntry(packageFile) {
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8'))
  const bundles = pkg?.dsh?.profile?.bundles
  if (!Array.isArray(bundles) || !bundles.includes(PLUGIN_NAME)) return false
  pkg.dsh.profile.bundles = bundles.filter((item) => item !== PLUGIN_NAME)
  writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  return true
}

function inspect(options) {
  return inspectMount({ pluginName: PLUGIN_NAME, argv: argvFor(options.profile) })
}

function commandCheck(options) {
  try {
    printInspection(inspect(options))
    return 0
  } catch (error) {
    console.error(`profile:check failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function commandRepair(options) {
  let inspection
  try {
    inspection = inspect(options)
  } catch (error) {
    console.error(`profile:repair failed to inspect: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  printInspection(inspection)

  if (inspection.state !== 'manual' && inspection.state !== 'duplicate') {
    console.log('[repair] 无需修复：安装方式正常或无法判定。')
    return 0
  }

  const targets = []
  for (const insert of inspection.manualInserts) {
    if (!targets.includes(insert.file)) targets.push(insert.file)
  }
  if (!inspection.bundleRegistered && inspection.files?.profilePackage) {
    targets.push(inspection.files.profilePackage)
  }
  console.log('[repair] 将修改以下文件（修改前会先备份）：')
  for (const file of targets) console.log(`  - ${file}`)

  const result = applyMountRepair(inspection)
  if (!result.ok) {
    console.error('[repair] 修复未完成：')
    for (const line of result.guidance || []) console.error(`  - ${line}`)
    for (const issue of result.remainingIssues || []) console.error(`  - [${issue.code}] ${issue.message}`)
    return 1
  }

  if (result.changed.length === 0) {
    console.log('[repair] 未修改任何文件。')
    return 0
  }
  console.log('[repair] 已修改：')
  for (const file of result.changed) console.log(`  - ${file}`)
  console.log(`[repair] 备份目录：${result.backupDir}`)
  if (result.remainingIssues.length > 0) {
    console.log('[repair] 剩余待处理问题：')
    for (const issue of result.remainingIssues) console.log(`  - [${issue.code}] ${issue.message}`)
  }
  console.log('[repair] restart DSH required：请完整重启 DSH 使挂载变更生效。')
  return 0
}

async function commandInstall(options) {
  if (!options.spec) {
    console.error('用法：node scripts/profile-maintenance.mjs install --spec <pnpm spec> [--profile <name>]')
    return 1
  }
  const inspection = inspect(options)
  if (!inspection.profileDir) {
    console.error('[install] 无法定位 profile 目录。请用 --profile <name> 指定目标 profile。')
    if (inspection.reason) console.error(`  - ${inspection.reason}`)
    return 1
  }
  const packageFile = inspection.files?.profilePackage
  const packageExisted = Boolean(packageFile && existsSync(packageFile))

  console.log(`[install] 将在 ${inspection.profileDir} 执行：${PNPM} add ${options.spec}`)
  console.log(`[install] 完成后将确保 ${PLUGIN_NAME} 位于 dsh.profile.bundles。`)

  const code = await runPnpm(['add', options.spec], inspection.profileDir)
  if (code !== 0) {
    console.error(`[install] pnpm add 失败（退出码 ${code}），未修改 dsh.profile.bundles。`)
    return code || 1
  }
  if (!packageFile || !existsSync(packageFile)) {
    console.error(`[install] 安装后未找到 ${packageFile || 'profile package.json'}。`)
    return 1
  }
  if (!packageExisted) console.log('[install] profile package.json 由 pnpm 创建。')

  if (ensureBundleEntry(packageFile)) {
    console.log(`[install] 已写入 dsh.profile.bundles：${PLUGIN_NAME}`)
  } else {
    console.log(`[install] dsh.profile.bundles 已包含 ${PLUGIN_NAME}，无需变更。`)
  }

  const after = inspect(options)
  if (after.manualInserts.length > 0) {
    console.warn('[install] 仍检测到手工 - insert: 挂载块；请运行 profile-maintenance.mjs repair 后再重启 DSH：')
    for (const insert of after.manualInserts) console.warn(`  - ${insert.file}:${insert.line}`)
  } else {
    console.log('[install] 未检测到手工挂载。请完整重启 DSH。')
  }
  return 0
}

async function commandUninstall(options) {
  const inspection = inspect(options)
  printInspection(inspection)

  if (inspection.manualInserts.length > 0) {
    console.error('[uninstall] 检测到手工 - insert: 挂载块，已拒绝卸载。')
    console.error('[uninstall] 请先运行 profile-maintenance.mjs repair 移除手工挂载，再执行卸载。')
    for (const insert of inspection.manualInserts) console.error(`  - ${insert.file}:${insert.line}`)
    return 1
  }
  if (!inspection.profileDir || !inspection.files?.profilePackage) {
    console.error('[uninstall] 无法定位 profile 目录。请用 --profile <name> 指定目标 profile。')
    return 1
  }

  const packageFile = inspection.files.profilePackage
  const hasBundle = inspection.bundleRegistered
  const hasDependency = Boolean(inspection.dependency)
  if (!hasBundle && !hasDependency) {
    console.log(`[uninstall] profile ${inspection.profile || ''} 未安装 ${PLUGIN_NAME}，无需卸载。`)
    return 0
  }

  console.log(`[uninstall] 将先在 ${inspection.profileDir} 执行：${PNPM} remove ${PLUGIN_NAME}`)
  console.log(`[uninstall] 成功后再从 ${packageFile} 的 dsh.profile.bundles 移除 ${PLUGIN_NAME}（如存在）。`)

  const code = await runPnpm(['remove', PLUGIN_NAME], inspection.profileDir)
  if (code !== 0) {
    console.error(`[uninstall] pnpm remove 失败（退出码 ${code}），未修改 dsh.profile.bundles。`)
    return code || 1
  }

  if (removeBundleEntry(packageFile)) {
    console.log(`[uninstall] 已从 dsh.profile.bundles 移除 ${PLUGIN_NAME}。`)
  }

  const after = inspect(options)
  console.log(`[uninstall] 卸载后状态：${after.state}`)
  if (after.manualInserts.length > 0) {
    console.warn('[uninstall] 仍检测到手工挂载，请运行 profile-maintenance.mjs repair。')
  }
  console.log('[uninstall] 请完整重启 DSH 使卸载生效。')
  return 0
}

async function main(argv) {
  const options = parseArgs(argv)
  switch (options.command) {
    case 'check':
      return commandCheck(options)
    case 'repair':
      return commandRepair(options)
    case 'install':
      return commandInstall(options)
    case 'uninstall':
      return commandUninstall(options)
    default:
      console.error('用法：node scripts/profile-maintenance.mjs <check|repair|install|uninstall> [--profile <name>] [--spec <pnpm spec>]')
      return 1
  }
}

process.exitCode = await main(process.argv.slice(2))
