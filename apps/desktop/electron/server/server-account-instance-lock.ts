import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

// @@@pid-record - server.lock only tells status readers who holds the guard and decides nothing: whatever is there was
// left by a process that has exited. Renamed into place, so a reader never sees it half written; the descriptor stays
// open while the lock is held, which is how a reader tells the holder from a recycled PID (server-account-lock-probe).
function publishPid(file: string): number {
  const pending = `${file}.${process.pid}`
  const fd = fs.openSync(pending, 'w', 0o600)
  try {
    fs.writeFileSync(fd, String(process.pid))
    fs.renameSync(pending, file)
  } catch (error) { fs.closeSync(fd); throw error }
  return fd
}

/** The permanent guard uses SQLite's kernel locks, automatically released on
 * process death. Never unlink it or recover it by inspecting another PID. */
export class AccountInstanceLock {
  private held: { fd: number; file: string; guard: DatabaseSync } | null = null
  get acquired(): boolean { return this.held !== null }

  /** Held already: true for its own directory (the desktop account process takes it before its server starts), false for another. */
  acquire(dataDir: string): boolean {
    const file = path.join(dataDir, 'server.lock')
    if (this.held) return this.held.file === file
    // Status/link commands never acquire this lock. Load the built-in only for
    // account startup, without introducing a native addon or CLI startup warning.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const gate = path.join(dataDir, 'server-lock.sqlite')
    const guard = new DatabaseSync(gate, { timeout: 0 })
    try {
      // Do not open/close this file outside SQLite: closing another descriptor
      // can release all POSIX record locks held by this process on its inode.
      fs.chmodSync(gate, 0o600)
      // @@@one-winner - BEGIN IMMEDIATE holds SQLite's RESERVED lock, which one connection at a time can hold and whose
      // taking never waits on another's SHARED: busy (5) here means another process holds it. BEGIN EXCLUSIVE also had to
      // wait for every SHARED to go, so two processes at the same instant could each block the other and both be refused.
      guard.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE')
      this.held = { fd: publishPid(file), file, guard }
      return true
    } catch (error) {
      guard.close()
      if ((error as { errcode?: number }).errcode === 5) return false
      throw error
    }
  }

  release(): void {
    const held = this.held
    if (!held) return
    this.held = null
    try { fs.rmSync(held.file, { force: true }) } finally { try { fs.closeSync(held.fd) } finally { held.guard.close() } }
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
