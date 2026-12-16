import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { accountLockHolder, sameAccountLockInode } from './server-account-lock'

function matches(name: string, saved: fs.BigIntStats): boolean {
  const current = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false })
  return !!current?.isFile() && sameAccountLockInode(saved, current)
}

function removeOwn(name: string, saved: fs.BigIntStats): void {
  if (matches(name, saved)) fs.unlinkSync(name)
}

// Keep the pending name as a second live link to the published inode. Unlike a
// saved inode number, this name pins that generation even after a legacy rename.
function prefix(gate: fs.BigIntStats, pid: string): string {
  return `.server-lock-pending-v1-${gate.dev}-${gate.ino}-${pid}-`
}

function witness(dir: string, gate: fs.BigIntStats, fd: number, saved: fs.BigIntStats) {
  if (!saved.isFile() || saved.nlink !== 2n || !saved.ino || !gate.ino) return
  const pid = fs.readFileSync(fd, 'utf8')
  if (!Number.isSafeInteger(Number(pid)) || Number(pid) <= 0 || String(Number(pid)) !== pid) return
  const start = prefix(gate, pid)
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(start) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name.slice(start.length))) continue
    const proof = path.join(dir, name)
    if (matches(proof, saved)) return { name: proof, pid }
  }
}

// Restore the moved name even if revalidation itself failed. Never overwrite a
// legacy contender that published while the canonical name was absent.
function restore(retired: string, file: string): void {
  try { fs.linkSync(retired, file) } catch (error) {
    throw new Error('Concurrent legacy account lock replacement; preserving both lock inodes', { cause: error })
  }
  fs.unlinkSync(retired)
}

function pidDenied(error: unknown): boolean {
  const e = error as { code?: string; cause?: NodeJS.ErrnoException }
  return e?.code === 'ACCOUNT_LOCK_UNVERIFIABLE' && e.cause?.code === 'EPERM' && e.cause.syscall === 'kill'
}

function retire(dir: string, file: string, gate: string, generation: fs.BigIntStats,
  saved: fs.BigIntStats, proof: ReturnType<typeof witness>): boolean {
  const retired = path.join(dir, `.server-lock-retired-${randomUUID()}`)
  // Legacy contenders do not take the kernel guard. Check AFTER moving
  // the inode, and exclusively restore any replacement instead of deleting it.
  try { fs.renameSync(file, retired) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  let verified = false
  try {
    verified = matches(retired, saved) && matches(gate, generation)
      && (!proof || (matches(proof.name, saved) && fs.lstatSync(retired, { bigint: true }).nlink === 2n
        && fs.readFileSync(retired, 'utf8') === proof.pid))
    if (!verified) return false
  } finally {
    if (!verified) restore(retired, file)
  }
  fs.unlinkSync(retired)
  if (proof) removeOwn(proof.name, saved)
  return true
}

function clearPrior(dataDir: string, file: string, gate: string, generation: fs.BigIntStats, existing: boolean): boolean {
  let previous: number
  try { previous = fs.openSync(file, 'r') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
  try {
    // Pin the old inode until the rename has been validated. Once its last
    // FD closes, Linux may immediately reuse the same inode for a new lock.
    const saved = fs.fstatSync(previous, { bigint: true })
    const proof = existing ? witness(dataDir, generation, previous, saved) : undefined
    try {
      if (accountLockHolder(dataDir) !== null) return false
    } catch (error) {
      // Only this guarded publisher could have created the pinned pair.
      // Holding the lock (BEGIN IMMEDIATE) proves it exited. Never infer that from EPERM alone.
      if (!proof || !pidDenied(error)) throw error
    }
    if (!matches(gate, generation) || !matches(file, saved)) return false
    return retire(dataDir, file, gate, generation, saved, proof)
  } finally { fs.closeSync(previous) }
}

/** The permanent guard uses SQLite's kernel locks, automatically released on
 * process death. Never unlink it or recover it by inspecting another PID. */
export class AccountInstanceLock {
  private held: { fd: number; file: string; pending: string; guard: DatabaseSync } | null = null
  get acquired(): boolean { return this.held !== null }

  /** Held already: true for its own directory (the desktop account process takes it before its server starts), false for another. */
  acquire(dataDir: string): boolean {
    if (this.held) return this.held.file === path.join(dataDir, 'server.lock')
    // Status/link commands never acquire this lock. Load the built-in only for
    // account startup, without introducing a native addon or CLI startup warning.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const gate = path.join(dataDir, 'server-lock.sqlite')
    const before = fs.lstatSync(gate, { bigint: true, throwIfNoEntry: false })
    // Even on first creation, establish the identity before opening the locking connection.
    if (!before) new DatabaseSync(gate, { timeout: 0 }).close()
    const generation = before ?? fs.lstatSync(gate, { bigint: true })
    if (!generation.isFile()) return false
    const guard = new DatabaseSync(gate, { timeout: 0 })
    let acquired = false
    try {
      // Do not open/close this file outside SQLite: closing another descriptor
      // can release all POSIX record locks held by this process on its inode.
      fs.chmodSync(gate, 0o600)
      // @@@one-winner - BEGIN IMMEDIATE holds SQLite's RESERVED lock, which one connection at a time can hold and whose
      // taking never waits on another's SHARED: busy (5) here means another process holds it. BEGIN EXCLUSIVE also had to
      // wait for every SHARED to go, so two processes at the same instant could each block the other and both be refused.
      try { guard.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE') } catch (error) {
        if ((error as { errcode?: number }).errcode === 5) return false
        throw error
      }
      if (!matches(gate, generation)) return false
      const file = path.join(dataDir, 'server.lock')
      if (!clearPrior(dataDir, file, gate, generation, !!before)) return false
      // Publish a fully written PID atomically. A crash before publication must
      // not leave an empty canonical file indistinguishable from a live legacy
      // creator that has opened its FD but has not written its PID yet.
      const pending = path.join(dataDir, prefix(generation, String(process.pid)) + randomUUID())
      const fd = fs.openSync(pending, 'wx', 0o600)
      try {
        fs.writeFileSync(fd, String(process.pid))
        try { fs.linkSync(pending, file) } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
          throw error
        }
        const published = fs.fstatSync(fd, { bigint: true })
        if (!matches(file, published) || !matches(gate, generation)) {
          removeOwn(file, published)
          return false
        }
        this.held = { fd, file, pending, guard }
        acquired = true
        return true
      } finally {
        if (!acquired) try { removeOwn(pending, fs.fstatSync(fd, { bigint: true })) } finally { fs.closeSync(fd) }
      }
    } finally { if (!acquired) guard.close() }
  }

  release(): void {
    const held = this.held
    if (!held) return
    this.held = null
    try {
      const stat = fs.fstatSync(held.fd, { bigint: true })
      removeOwn(held.file, stat)
      removeOwn(held.pending, stat)
    } finally { try { fs.closeSync(held.fd) } finally { held.guard.close() } }
  }
}

// @@@process-locks - The account locks this process holds, one per directory, kept in this process only. Every opener of
// a directory in this process (the server's single-instance lock, the desktop account process, session data) asks here:
// a directory this process already holds answers true, any other is taken with its own lock. Nothing outside the process
// (an inherited environment variable, a file) ever counts as holding one.
const processLocks = new Map<string, AccountInstanceLock>()

/** Takes a directory's account lock for this process until it exits, or finds it already held here. */
export function holdDirectory(dataDir: string): boolean {
  const key = path.resolve(dataDir)
  const lock = processLocks.get(key) ?? new AccountInstanceLock()
  if (!lock.acquire(key)) return false
  processLocks.set(key, lock)
  return true
}

/** Lets go of a directory this process took only for a while (the session upgrade's targets): another process may open it. */
export function releaseDirectory(dataDir: string): void {
  const key = path.resolve(dataDir)
  processLocks.get(key)?.release()
  processLocks.delete(key)
}

export function holdsAnyDirectory(): boolean {
  return [...processLocks.values()].some(lock => lock.acquired)
}

export function releaseHeldDirectories(): void {
  for (const lock of processLocks.values()) lock.release()
  processLocks.clear()
}
