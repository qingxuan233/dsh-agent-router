/**
 * Read-only inspection of how `dsh-agent-router` is mounted in a DSH profile,
 * plus one safe repair path for hand-written `- insert:` blocks.
 *
 * A standard install registers the package in `dsh.profile.bundles`; a manual
 * mount copies the package's `- insert:` block into the profile (or home)
 * `cordis.patch.yml`. Manual mounts make DSH refuse to uninstall the bundle
 * with “其他配置仍在使用这个组合包的组件”. Everything here is local, synchronous,
 * dependency-free, and never throws.
 *
 * @module dsh-agent-router/lib/profile-mount
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const DEFAULT_PLUGIN = 'dsh-agent-router'
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']
const INSERT_START = /^- insert:(?:\s|$)/
const TOP_LEVEL_ITEM = /^- /

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function readText(file) {
  if (!file) return null
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function readJson(file) {
  const text = readText(file)
  if (text === null) return null
  const clean = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
  try {
    return JSON.parse(clean)
  } catch {
    return null
  }
}

function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

function isDirectory(file) {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}

function stripEol(line) {
  return line.replace(/\r?\n$/, '')
}

/** Split text into lines while keeping each line's own line ending. */
function splitLines(text) {
  const lines = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      const end = i + 1
      lines.push(text.slice(start, end))
      start = end
    }
  }
  if (start < text.length) lines.push(text.slice(start))
  return lines
}

function dependencySpec(pkg, pluginName) {
  if (!pkg || typeof pkg !== 'object') return null
  for (const field of DEP_FIELDS) {
    const deps = pkg[field]
    if (deps && typeof deps === 'object' && typeof deps[pluginName] === 'string') {
      return deps[pluginName]
    }
  }
  return null
}

function bundlesOf(pkg) {
  const bundles = pkg?.dsh?.profile?.bundles
  return Array.isArray(bundles) ? bundles.filter(item => typeof item === 'string') : []
}

function profileFromArgv(argv) {
  const args = Array.isArray(argv) ? argv.map(String) : []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--profile') {
      const value = args[i + 1]
      if (value && !value.startsWith('-')) return value
    } else if (arg.startsWith('--profile=')) {
      const value = arg.slice('--profile='.length)
      if (value) return value
    }
  }
  return null
}

function scanProfiles(homeRoot, pluginName) {
  const profilesRoot = join(homeRoot, 'profiles')
  let entries = []
  try {
    entries = readdirSync(profilesRoot, { withFileTypes: true })
  } catch {
    return []
  }
  const matches = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const profileDir = join(profilesRoot, entry.name)
    const pkg = readJson(join(profileDir, 'package.json'))
    const dependency = dependencySpec(pkg, pluginName)
    if (dependency !== null) matches.push({ profile: entry.name, profileDir, dependency })
  }
  return matches
}

function findInsertBlocks(text, pluginName) {
  const lines = splitLines(text)
  const nameRe = new RegExp(`name:\\s*['"]?${escapeRegExp(pluginName)}(?![\\w.-])`)
  const blocks = []
  let index = 0
  while (index < lines.length) {
    if (INSERT_START.test(stripEol(lines[index]))) {
      let end = index + 1
      while (end < lines.length && !TOP_LEVEL_ITEM.test(stripEol(lines[end]))) end += 1
      const body = lines.slice(index, end).map(stripEol).join('\n')
      if (nameRe.test(body)) {
        blocks.push({ startLine: index + 1, endLine: end, startIndex: index, endIndex: end })
      }
      index = end
    } else {
      index += 1
    }
  }
  return blocks
}

/**
 * Remove every top-level `- insert:` block that references `pluginName`.
 * Other content (comments, blank lines, `- id: agent-router` config rows, and
 * other bundles' insert blocks) is preserved byte-for-byte.
 *
 * @param {string} text
 * @param {string} [pluginName]
 * @returns {{ text: string, removed: Array<{ startLine: number, endLine: number }> }}
 */
export function removeManualInserts(text, pluginName = DEFAULT_PLUGIN) {
  if (typeof text !== 'string' || text.length === 0) return { text: text ?? '', removed: [] }
  const lines = splitLines(text)
  const blocks = findInsertBlocks(text, pluginName)
  if (blocks.length === 0) return { text, removed: [] }
  const drop = new Set()
  for (const block of blocks) {
    for (let i = block.startIndex; i < block.endIndex; i += 1) drop.add(i)
  }
  const kept = lines.filter((_, index) => !drop.has(index))
  return {
    text: kept.join(''),
    removed: blocks.map(block => ({ startLine: block.startLine, endLine: block.endLine })),
  }
}

function unknownResult({ pluginName, homeRoot, files, reason, issues = [], guidance = [] }) {
  return {
    state: 'unknown',
    profile: null,
    profileDir: null,
    home: homeRoot,
    pluginName,
    files,
    bundleRegistered: false,
    dependency: null,
    manualInserts: [],
    issues,
    guidance,
    reason,
  }
}

/**
 * Inspect how the plugin is mounted in a DSH home.
 *
 * @param {{
 *   pluginName?: string,
 *   home?: string,
 *   argv?: string[],
 *   env?: Record<string, string|undefined>,
 * }} [options]
 * @returns {{
 *   state: 'ok'|'manual'|'duplicate'|'unknown',
 *   profile: string|null,
 *   profileDir: string|null,
 *   home: string,
 *   pluginName: string,
 *   files: { profilePatch: string|null, homePatch: string, profilePackage: string|null },
 *   bundleRegistered: boolean,
 *   dependency: string|null,
 *   manualInserts: Array<{ file: string, line: number }>,
 *   issues: Array<{ code: string, message: string, file?: string }>,
 *   guidance: string[],
 *   reason: string|null,
 * }}
 */
export function inspectMount({
  pluginName = DEFAULT_PLUGIN,
  home,
  argv = process.argv.slice(2),
  env = process.env,
} = {}) {
  try {
    const homeRoot = resolve(home || env?.DSH_HOME || join(homedir(), '.dsh'))
    const homePatch = join(homeRoot, 'cordis.patch.yml')

    let profile = null
    let profileDir = null
    let dependency = null
    let ambiguous = []

    const requested = profileFromArgv(argv)
    if (requested) {
      const candidate = join(homeRoot, 'profiles', requested)
      if (isDirectory(candidate)) {
        profile = requested
        profileDir = candidate
      }
    }

    if (!profileDir) {
      const matches = scanProfiles(homeRoot, pluginName)
      if (matches.length === 1) {
        const match = matches[0]
        profile = match.profile
        profileDir = match.profileDir
        dependency = match.dependency
      } else if (matches.length > 1) {
        ambiguous = matches
      }
    }

    const profilePackage = profileDir ? join(profileDir, 'package.json') : null
    const profilePatch = profileDir ? join(profileDir, 'cordis.patch.yml') : null
    const files = { profilePatch, homePatch, profilePackage }

    if (ambiguous.length > 0) {
      const names = ambiguous.map(match => match.profile)
      return unknownResult({
        pluginName,
        homeRoot,
        files,
        reason: `多个 profile 都声明了 ${pluginName} 依赖（${names.join(', ')}）。`,
        issues: [{
          code: 'ambiguous-profile',
          message: `多个 profile 同时声明了 ${pluginName} 依赖（${names.join(', ')}）。请用 --profile <name> 指定要检查的 profile 后重试。`,
        }],
        guidance: ['使用 --profile <name> 指定目标 profile。'],
      })
    }

    if (!profileDir) {
      return unknownResult({
        pluginName,
        homeRoot,
        files,
        reason: `未在 ${join(homeRoot, 'profiles')} 下找到声明了 ${pluginName} 依赖的 profile。`,
        guidance: [`请先在目标 profile 中安装 ${pluginName}。`],
      })
    }

    const pkg = readJson(profilePackage)
    if (dependency === null) dependency = dependencySpec(pkg, pluginName)
    const bundleRegistered = bundlesOf(pkg).includes(pluginName)

    const manualInserts = []
    for (const file of [profilePatch, homePatch]) {
      const text = readText(file)
      if (text === null) continue
      for (const block of findInsertBlocks(text, pluginName)) {
        manualInserts.push({ file, line: block.startLine })
      }
    }

    const issues = []
    const guidance = []
    const addGuidance = (line) => {
      if (line && !guidance.includes(line)) guidance.push(line)
    }
    let state = 'unknown'
    let reason = null

    if (manualInserts.length > 0) {
      state = bundleRegistered ? 'duplicate' : 'manual'
      for (const insert of manualInserts) {
        const message = state === 'duplicate'
          ? `同时检测到标准 bundle 注册与手工 insert（${insert.file} 第 ${insert.line} 行）。这会让 DSH 卸载时提示“其他配置仍在使用这个组合包的组件”。请运行 profile-maintenance.mjs repair 移除手工块并重启 DSH。`
          : `检测到手工挂载：${insert.file} 第 ${insert.line} 行的顶层 - insert: 块引用了 ${pluginName}。这会让 DSH 卸载时提示“其他配置仍在使用这个组合包的组件”。请删除该块，改用标准 bundle 安装，并运行 profile-maintenance.mjs repair 后重启 DSH。`
        issues.push({ code: state === 'duplicate' ? 'duplicate-mount' : 'manual-mount', message, file: insert.file })
      }
      addGuidance('删除手写的 - insert: 挂载块（保留 - id: agent-router 配置行）。')
      addGuidance('在 profile 目录执行 node node_modules/dsh-agent-router/scripts/profile-maintenance.mjs repair（仓库开发者可用 npm run profile:repair）。')
      addGuidance('修复后完整重启 DSH。')
      if (manualInserts.some(insert => insert.file === homePatch)) {
        addGuidance('home 级 cordis.patch.yml 会作用于所有 profile，请确认只移除本插件的块。')
      }
      if (dependency === null) {
        issues.push({
          code: 'missing-dependency',
          message: `${profilePackage} 未声明 ${pluginName} 依赖，无法自动修复。请先安装插件（DSH 插件页安装，或在仓库根执行 npm run profile:install -- --spec <版本>），再运行 repair。`,
          file: profilePackage,
        })
        addGuidance('先安装插件：DSH 插件页，或在仓库根执行 npm run profile:install -- --spec <版本>。')
      }
    } else if (bundleRegistered) {
      if (dependency === null) {
        state = 'unknown'
        reason = 'bundle 已注册，但 profile 的 package.json 未声明该依赖。'
        issues.push({
          code: 'missing-dependency',
          message: `${profilePackage} 未声明 ${pluginName} 依赖；bundle 注册可能无法加载。请重新安装（DSH 插件页，或在仓库根执行 npm run profile:install -- --spec <版本>）。`,
          file: profilePackage,
        })
        addGuidance('先安装插件：DSH 插件页，或在仓库根执行 npm run profile:install -- --spec <版本>。')
      } else {
        state = 'ok'
      }
    } else if (dependency !== null) {
      state = 'unknown'
      reason = `依赖已存在，但 ${pluginName} 未注册到 dsh.profile.bundles。`
      addGuidance('重新安装以写入 dsh.profile.bundles：npm run profile:install -- --spec <版本>。')
    } else {
      state = 'unknown'
      reason = `profile ${profile} 尚未安装 ${pluginName}。`
      addGuidance(`请先在 profile 目录安装 ${pluginName}。`)
    }

    return {
      state,
      profile,
      profileDir,
      home: homeRoot,
      pluginName,
      files,
      bundleRegistered,
      dependency,
      manualInserts,
      issues,
      guidance,
      reason,
    }
  } catch (error) {
    return unknownResult({
      pluginName,
      homeRoot: home || env?.DSH_HOME || '',
      files: { profilePatch: null, homePatch: '', profilePackage: null },
      reason: `检测安装方式失败：${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

function timestamp(date) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function backupName(file, files) {
  if (file === files.profilePatch) return 'profile-cordis.patch.yml'
  if (file === files.homePatch) return 'home-cordis.patch.yml'
  if (file === files.profilePackage) return 'profile-package.json'
  return basename(file)
}

function ensureBundleEntry(packageFile, pluginName) {
  const pkg = readJson(packageFile)
  if (!pkg || typeof pkg !== 'object') return false
  if (bundlesOf(pkg).includes(pluginName)) return false
  if (!pkg.dsh || typeof pkg.dsh !== 'object') pkg.dsh = {}
  if (!pkg.dsh.profile || typeof pkg.dsh.profile !== 'object') pkg.dsh.profile = {}
  if (!Array.isArray(pkg.dsh.profile.bundles)) pkg.dsh.profile.bundles = []
  pkg.dsh.profile.bundles.push(pluginName)
  writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  return true
}

/**
 * Repair a manual or duplicate mount: back up every file that changes, remove
 * the hand-written insert blocks, and ensure the standard bundle entry exists.
 *
 * @param {ReturnType<typeof inspectMount>} inspection
 * @param {{ now?: Date }} [options]
 * @returns {{
 *   ok: boolean,
 *   changed: string[],
 *   backupDir: string|null,
 *   restartRequired: boolean,
 *   remainingIssues: Array<{ code: string, message: string, file?: string }>,
 *   guidance?: string[],
 *   error?: string,
 * }}
 */
export function applyMountRepair(inspection, { now = new Date() } = {}) {
  const safe = inspection && typeof inspection === 'object' ? inspection : {}
  const pluginName = safe.pluginName || DEFAULT_PLUGIN
  const files = safe.files || {}
  const issues = Array.isArray(safe.issues) ? safe.issues : []

  if (safe.state !== 'manual' && safe.state !== 'duplicate') {
    return {
      ok: true,
      changed: [],
      backupDir: null,
      restartRequired: false,
      remainingIssues: issues,
    }
  }

  if (!safe.dependency) {
    return {
      ok: false,
      changed: [],
      backupDir: null,
      restartRequired: false,
      remainingIssues: issues,
      guidance: [`未检测到 ${pluginName} 依赖，未修改任何文件。请先安装插件（DSH 插件页，或在仓库根执行 npm run profile:install -- --spec <版本>）后再修复。`],
    }
  }

  if (!safe.profileDir || !files.profilePackage) {
    return {
      ok: false,
      changed: [],
      backupDir: null,
      restartRequired: false,
      remainingIssues: issues,
      guidance: ['无法定位 profile 目录，未修改任何文件。请用 --profile <name> 指定后重试。'],
    }
  }

  const inserts = Array.isArray(safe.manualInserts) ? safe.manualInserts : []
  const profileHasInsert = inserts.some(insert => insert.file === files.profilePatch)
  const homeHasInsert = inserts.some(insert => insert.file === files.homePatch)
  const bundleMissing = !safe.bundleRegistered

  const backupTargets = []
  if (profileHasInsert && isFile(files.profilePatch)) backupTargets.push(files.profilePatch)
  if (homeHasInsert && isFile(files.homePatch)) backupTargets.push(files.homePatch)
  if (bundleMissing && isFile(files.profilePackage)) backupTargets.push(files.profilePackage)

  if (backupTargets.length === 0) {
    return {
      ok: true,
      changed: [],
      backupDir: null,
      restartRequired: false,
      remainingIssues: issues,
    }
  }

  let backupDir = null
  const changed = []
  try {
    backupDir = join(safe.home || dirname(dirname(safe.profileDir)), 'backups', `agent-router-mount-${timestamp(now)}`)
    mkdirSync(backupDir, { recursive: true })
    for (const file of backupTargets) {
      copyFileSync(file, join(backupDir, backupName(file, {
        profilePatch: files.profilePatch,
        homePatch: files.homePatch,
        profilePackage: files.profilePackage,
      })))
    }

    for (const file of [files.profilePatch, files.homePatch]) {
      if (!file || !isFile(file)) continue
      const original = readText(file)
      if (original === null) continue
      const result = removeManualInserts(original, pluginName)
      if (result.removed.length === 0) continue
      writeFileSync(file, result.text, 'utf8')
      changed.push(file)
    }

    if (bundleMissing && ensureBundleEntry(files.profilePackage, pluginName)) {
      changed.push(files.profilePackage)
    }
  } catch (error) {
    return {
      ok: false,
      changed,
      backupDir,
      restartRequired: changed.length > 0,
      remainingIssues: issues,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  let remainingIssues = []
  try {
    const argv = safe.profile ? ['--profile', safe.profile] : []
    remainingIssues = inspectMount({ pluginName, home: safe.home, argv }).issues
  } catch {
    remainingIssues = []
  }

  return {
    ok: changed.length > 0,
    changed,
    backupDir,
    restartRequired: changed.length > 0,
    remainingIssues,
  }
}
