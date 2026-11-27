/**
 * Optional Git worktree isolation for parallel multi-agent edits.
 * Worktrees live under OS temp dir to avoid polluting the repository tree.
 * @module dsh-agent-router/lib/worktree
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  const repoHash = createHash('sha1').update(repoRoot).digest('hex').slice(0, 10)
  const baseDir = join(tmpdir(), 'dsh-router-worktrees', repoHash)
  mkdirSync(baseDir, { recursive: true })
  const safeId = String(runId).replace(/[^a-zA-Z0-9_-]/g, '-')
  const worktreePath = join(baseDir, safeId)
  const branch = `dsh-router/${safeId}`
  await git(['worktree', 'add', '-b', branch, worktreePath], repoRoot)
  return { repoRoot, worktreePath, branch }
}

/**
 * Collect git status and diff stat inside an isolated worktree after an agent run.
 * @param {{ repoRoot: string, worktreePath: string, branch: string }} wt
 */
export async function inspectWorktreeDiff(wt) {
  try {
    const [status, diffStat, ahead] = await Promise.all([
      git(['status', '--short'], wt.worktreePath),
      git(['diff', '--stat'], wt.worktreePath),
      git(['rev-list', '--count', `HEAD..HEAD`], wt.worktreePath).catch(() => ({ stdout: '0' })),
    ])
    return {
      worktreePath: wt.worktreePath,
      branch: wt.branch,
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
