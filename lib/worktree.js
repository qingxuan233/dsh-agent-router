/**
 * Optional Git worktree isolation for parallel multi-agent edits.
 * Worktrees live under OS temp dir to avoid polluting the repository tree.
 * @module dsh-agent-router/lib/worktree
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function git(args, cwd) {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd,
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
  })
  return { stdout: stdout.trim(), stderr: stderr.trim() }
}

/**
 * Resolve the Git repository root for `cwd`, or null if not a Git repo.
 * @param {string} cwd
 */
export async function getRepoRoot(cwd) {
  try {
    const { stdout } = await git(['rev-parse', '--show-toplevel'], cwd)
    return stdout || null
  } catch {
    return null
  }
}

/**
 * Create an isolated Git worktree and branch for a dispatched agent run.
 * @param {{ cwd: string, runId: string }} opts
 */
export async function createIsolatedWorktree({ cwd, runId }) {
  const repoRoot = await getRepoRoot(cwd)
  if (!repoRoot) {
    throw new Error(`use_worktree requires a Git repository, but "${cwd}" is not inside one`)
  }
  const { stdout: baseCommit } = await git(['rev-parse', 'HEAD'], repoRoot)
  const repoHash = createHash('sha1').update(repoRoot).digest('hex').slice(0, 10)
  const baseDir = join(tmpdir(), 'dsh-router-worktrees', repoHash)
  mkdirSync(baseDir, { recursive: true })
  const safeId = String(runId).replace(/[^a-zA-Z0-9_-]/g, '-')
  const worktreePath = join(baseDir, safeId)
  const branch = `dsh-router/${safeId}`
  await git(['worktree', 'add', '-b', branch, worktreePath], repoRoot)
  const relSubdir = relative(resolve(repoRoot), resolve(cwd))
  const effectiveCwd = relSubdir && !relSubdir.startsWith('..') && existsSync(join(worktreePath, relSubdir))
    ? join(worktreePath, relSubdir)
    : worktreePath
  return { repoRoot, worktreePath, effectiveCwd, branch, baseCommit }
}

/**
 * Collect git status and diff stat inside an isolated worktree after an agent run.
 * @param {{ repoRoot: string, worktreePath: string, branch: string, baseCommit?: string }} wt
 */
export async function inspectWorktreeDiff(wt) {
  try {
    const baseRef = wt.baseCommit || 'HEAD'
    const [status, diffStat, ahead] = await Promise.all([
      git(['status', '--short'], wt.worktreePath),
      git(['diff', '--stat', baseRef], wt.worktreePath),
      git(['rev-list', '--count', `${baseRef}..HEAD`], wt.worktreePath).catch(() => ({ stdout: '0' })),
    ])
    return {
      worktreePath: wt.worktreePath,
      branch: wt.branch,
      ...(wt.baseCommit ? { baseCommit: wt.baseCommit } : {}),
      dirty: status.stdout.length > 0,
      statusShort: status.stdout,
      diffStat: diffStat.stdout,
      aheadCount: Number(ahead.stdout || 0),
    }
  } catch (error) {
    return {
      worktreePath: wt.worktreePath,
      branch: wt.branch,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Remove a created worktree (and optionally its branch).
 * @param {{ repoRoot: string, worktreePath: string, branch?: string, deleteBranch?: boolean }} wt
 */
export async function cleanupIsolatedWorktree(wt) {
  await git(['worktree', 'remove', '--force', wt.worktreePath], wt.repoRoot).catch(() => {})
  rmSync(wt.worktreePath, { recursive: true, force: true })
  if (wt.deleteBranch && wt.branch) {
    await git(['branch', '-D', wt.branch], wt.repoRoot).catch(() => {})
  }
}

function parseStatusFiles(statusOutput) {
  if (!statusOutput) return []
  return statusOutput
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => line.slice(3).trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
}

async function previewMergeConflicts(repoRoot, branch) {
  try {
    const { stdout } = await git(['merge-tree', '--write-tree', 'HEAD', branch], repoRoot)
    return { canMergeCleanly: true, conflictFiles: [], tree: stdout.split(/\r?\n/)[0] || null }
  } catch (err) {
    const msg = `${err?.stdout || ''}\n${err?.stderr || ''}\n${err?.message || ''}`
    if (/unknown option|not a git command/i.test(msg)) {
      return { canMergeCleanly: null, conflictFiles: [], note: 'git merge-tree --write-tree unsupported by installed Git version' }
    }
    const conflicts = []
    for (const line of msg.split(/\r?\n/)) {
      const m = line.match(/CONFLICT\s*\([^)]+\):\s*Merge conflict in\s+(.+)$/i)
      if (m && !conflicts.includes(m[1].trim())) conflicts.push(m[1].trim())
    }
    return {
      canMergeCleanly: false,
      conflictFiles: conflicts,
      error: msg.trim().split(/\r?\n/).slice(-5).join('\n'),
    }
  }
}

/**
 * Inspect full patch diff, changed files, and merge-conflict preview for an isolated worktree.
 * @param {{ repoRoot: string, worktreePath: string, branch: string, baseCommit?: string }} wt
 * @param {{ maxBytes?: number }} [opts]
 */
export async function readWorktreePatch(wt, opts = {}) {
  const maxBytes = Math.max(1024, Math.min(512 * 1024, Number(opts.maxBytes ?? 32768)))
  const baseRef = wt.baseCommit || 'HEAD'
  const [status, diffStat, diffPatchRaw, ahead, changedNamesRaw, mergePreview] = await Promise.all([
    git(['status', '--short'], wt.worktreePath),
    git(['diff', '--stat', baseRef], wt.worktreePath),
    execFileAsync('git', ['diff', '--no-color', baseRef], {
      cwd: wt.worktreePath,
      windowsHide: true,
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
    }).then(r => r.stdout, () => ''),
    git(['rev-list', '--count', `${baseRef}..HEAD`], wt.worktreePath).catch(() => ({ stdout: '0' })),
    git(['diff', '--name-only', baseRef], wt.worktreePath).catch(() => ({ stdout: '' })),
    previewMergeConflicts(wt.repoRoot, wt.branch),
  ])

  const untrackedFiles = parseStatusFiles(status.stdout).filter(f => !changedNamesRaw.stdout.split(/\r?\n/).includes(f))
  const trackedFiles = changedNamesRaw.stdout ? changedNamesRaw.stdout.split(/\r?\n/).filter(Boolean) : []
  const files = [...new Set([...trackedFiles, ...untrackedFiles])]

  let patch = diffPatchRaw || ''
  let truncated = false
  if (Buffer.byteLength(patch, 'utf8') > maxBytes) {
    const buf = Buffer.from(patch, 'utf8')
    patch = buf.subarray(0, maxBytes).toString('utf8') + '\n... [truncated]'
    truncated = true
  }

  return {
    worktreePath: wt.worktreePath,
    branch: wt.branch,
    ...(wt.baseCommit ? { baseCommit: wt.baseCommit } : {}),
    dirty: status.stdout.length > 0,
    aheadCount: Number(ahead.stdout || 0),
    files,
    statusShort: status.stdout,
    diffStat: diffStat.stdout,
    patch,
    truncated,
    mergePreview,
  }
}

/**
 * Safely merge an isolated worktree branch back into the main repository's current HEAD
 * and optionally remove the temporary worktree & branch.
 *
 * @param {{ repoRoot: string, worktreePath: string, branch: string, baseCommit?: string }} wt
 * @param {{ strategy?: 'squash'|'ff-only'|'merge', commitMessage?: string, autoCommit?: boolean, cleanup?: boolean }} [opts]
 */
export async function mergeIsolatedWorktree(wt, opts = {}) {
  const strategy = ['squash', 'ff-only', 'merge'].includes(opts.strategy) ? opts.strategy : 'squash'
  const autoCommit = opts.autoCommit !== false
  const cleanup = opts.cleanup !== false

  const baseRef = wt.baseCommit || 'HEAD'
  const wtStatus = await git(['status', '--short'], wt.worktreePath)
  if (wtStatus.stdout.length > 0) {
    if (!autoCommit) {
      throw new Error(`Worktree ${wt.branch} has uncommitted changes; commit them or pass autoCommit=true`)
    }
    await git(['add', '-A'], wt.worktreePath)
    const msg = opts.commitMessage || `dsh-agent-router: commit changes on ${wt.branch}`
    await git(['commit', '-m', msg], wt.worktreePath)
  }

  const aheadRes = await git(['rev-list', '--count', `${baseRef}..HEAD`], wt.worktreePath).catch(() => ({ stdout: '0' }))
  const aheadCount = Number(aheadRes.stdout || 0)
  const filesRes = await git(['diff', '--name-only', `${baseRef}..HEAD`], wt.worktreePath).catch(() => ({ stdout: '' }))
  const changedFiles = filesRes.stdout ? filesRes.stdout.split(/\r?\n/).filter(Boolean) : []

  if (aheadCount === 0 && changedFiles.length === 0) {
    if (cleanup) {
      await cleanupIsolatedWorktree({ ...wt, deleteBranch: true })
    }
    return {
      merged: false,
      reason: 'no-changes',
      strategy,
      branch: wt.branch,
      files: [],
      cleaned: cleanup,
    }
  }

  // Ensure main checkout has no overlapping uncommitted modifications
  const mainStatus = await git(['status', '--short'], wt.repoRoot)
  if (mainStatus.stdout.length > 0) {
    const mainDirtyFiles = parseStatusFiles(mainStatus.stdout)
    const overlap = mainDirtyFiles.filter(f => changedFiles.includes(f))
    if (overlap.length > 0 || strategy !== 'ff-only') {
      throw new Error(
        `Main repository "${wt.repoRoot}" has uncommitted changes (${(overlap.length > 0 ? overlap : mainDirtyFiles).slice(0, 5).join(', ')}); commit or stash before merging ${wt.branch}`,
      )
    }
  }

  const mergeMsg = opts.commitMessage || `Merge ${wt.branch} via dsh-agent-router`
  try {
    if (strategy === 'ff-only') {
      await git(['merge', '--ff-only', wt.branch], wt.repoRoot)
    } else if (strategy === 'squash') {
      await git(['merge', '--squash', wt.branch], wt.repoRoot)
      await git(['commit', '-m', mergeMsg], wt.repoRoot)
    } else {
      await git(['merge', '--no-ff', '-m', mergeMsg, wt.branch], wt.repoRoot)
    }
  } catch (err) {
    await git(['merge', '--abort'], wt.repoRoot).catch(() => {})
    await git(['reset', '--merge'], wt.repoRoot).catch(() => {})
    throw new Error(`Failed to merge ${wt.branch} (${strategy}): ${err instanceof Error ? err.message : String(err)}`)
  }

  const { stdout: mergeCommit } = await git(['rev-parse', '--short', 'HEAD'], wt.repoRoot).catch(() => ({ stdout: '' }))
  if (cleanup) {
    await cleanupIsolatedWorktree({ ...wt, deleteBranch: true })
  }

  return {
    merged: true,
    strategy,
    branch: wt.branch,
    mergeCommit: mergeCommit || null,
    files: changedFiles,
    cleaned: cleanup,
  }
}
