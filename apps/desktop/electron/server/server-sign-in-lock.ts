import fs from 'node:fs'
import path from 'node:path'
import { storedPathPresent } from './stored-path'

type AccountLock = { acquire(dataDir: string): boolean; release(): void }

/**
 * @@@server-sign-in-lock - A server's sign-ins change one at a time: a login choosing its account's directory (which may
 * retire the one there and start another), checking whose it is and publishing; a logout's or an uninstall's check and
 * removal. All of it holds this lock, kept in the server home beside the account's directory, never inside it — so it
 * never moves with that directory, as the account's own lock does. Held by another: throws (one at a time, not queued).
 */
export class ServerSignInBusyError extends Error {}
export async function withServerSignInLock<T>(home: string, lock: AccountLock, run: () => T | Promise<T>): Promise<T> {
  const dir = path.join(home, 'sign-in')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lock.acquire(dir)) throw new ServerSignInBusyError('Another sign-in or sign-out of this server is under way: try again once it is done')
  try {
    return await run()
  } finally {
    lock.release()
  }
}

/**
 * Changes an account's sign-in in `dataDir` (`change`) only if it is still as it was decided on (`still`), judged while
 * holding the account's lock: a server of the account holds it while it runs (and refuses it here),
 * and every other writer of the sign-in comes through here too — a login publishing it, a logout or an uninstall
 * removing it — so none writes between another's check and its change. False: it was not as decided
 * any more, and nothing was changed.
 */
export function changeSignInUnderLock(dataDir: string, lock: AccountLock, still: () => boolean, change: () => void): boolean {
  // No directory, no sign-in stored in it.
  if (!storedPathPresent(dataDir)) return false
  if (!lock.acquire(dataDir)) throw new Error('The account is running, so its sign-in was not removed')
  try {
    if (!still()) return false
    change()
    return true
  } finally {
    lock.release()
  }
}
