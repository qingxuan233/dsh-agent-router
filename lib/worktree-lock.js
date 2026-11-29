/**
 * Cross-process lock for destructive worktree operations on one repository.
 *
 * Two DSH windows can point at the same repo; without a lock they may merge two
 * agent branches concurrently. The lock is a file under `.git/` and is treated
 * as stale when its owner pid is gone or its timestamp is too old.
 *
 * @module dsh-agent-router/lib/worktree-lock
 */

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_TTL_MS = 5 * 60_000

export function worktreeLockPath(repoRoot) {
  return join(repoRoot, '.git', 'dsh-agent-router.worktree.lock')
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

export function isStaleLock(lockPath, { ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  try {
    const info = JSON.parse(readFileSync(lockPath, 'utf8'))
    if (Number.isFinite(Number(info?.at)) && now - Number(info.at) > ttlMs) return true
    if (info?.pid && !isPidAlive(Number(info.pid))) return true
  } catch {
    // Unreadable payload: fall through to mtime-based staleness.
  }
  try {
    return now - statSync(lockPath).mtimeMs > ttlMs
  } catch {
    return false
  }
}

/**
 * @param {string} repoRoot
 * @param {{ ttlMs?: number, now?: number }} [opts]
 * @returns {{ acquired: boolean, lockPath: string, reason?: string, release: () => void }}
 */
export function acquireWorktreeLock(repoRoot, { ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}) {
  const lockPath = worktreeLockPath(repoRoot)
  const release = () => releaseWorktreeLock(repoRoot)
  try {
    mkdirSync(join(repoRoot, '.git'), { recursive: true })
  } catch {
    return { acquired: false, lockPath, reason: 'unwritable', release: () => {} }
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' })
      return { acquired: true, lockPath, release }
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        return { acquired: false, lockPath, reason: 'unwritable', release: () => {} }
      }
      if (!isStaleLock(lockPath, { ttlMs, now })) {
        return { acquired: false, lockPath, reason: 'held', release: () => {} }
      }
      try {
        rmSync(lockPath, { force: true })
      } catch {
        // A concurrent process may have released it already.
      }
    }
  }
  return { acquired: false, lockPath, reason: 'contended', release: () => {} }
}

export function releaseWorktreeLock(repoRoot) {
  try {
    rmSync(worktreeLockPath(repoRoot), { force: true })
  } catch {
    // Releasing a missing lock is harmless.
  }
}
