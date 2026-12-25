import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * @@@session-layout - Where an account's session data lives: `<session root>/accounts/<account id>/`, its journals and
 * timeline archive under the names here. This is the one rule: every process takes its directory from these functions
 * and none composes one itself; session-data-dir.ts opens the directory and runs every move into it.
 * - The desktop window and the desktop's account processes: the root is the desktop's userData. The window hands each
 *   account process `sessionDataDirFor(<desktop userData>, account)` as its directory (its userData), which it opens as is.
 * - A deployed server's account process: the root is that account's own data directory.
 */
export const SESSION_JOURNAL_DIR = 'session-journal'
export const SESSION_ARCHIVE_DIR = 'session-timeline-archive'
/** In an account's App sources: the ids of those the window put there, which are not the account's own (moved-paths.ts). */
export const BROUGHT_APP_SOURCES = '.brought.json'

export function sessionDataDirFor(root: string, accountId: string | null): string {
  if (accountId !== null && (accountId === 'signed-out' || !/^[A-Za-z0-9-]{1,64}$/.test(accountId))) throw new Error(`not an account id: ${accountId}`)
  return join(root, 'accounts', accountId ?? 'signed-out')
}

/**
 * No root of session data is an account's session directory (`<root>/accounts/<id>`): taking one as a root would move
 * that account's own sessions into a directory nested in it. Judged on the directory itself (through links, in any
 * letter case), since only a directory that exists has sessions to move.
 */
export function refuseAccountDirAsUserData(directory: string): void {
  const real = existsSync(directory) ? realpathSync(directory) : resolve(directory)
  if (basename(dirname(real)).toLowerCase() === 'accounts') throw new Error(`${directory} is an account's session directory; only that account's own process opens it, and it is no root`)
}

/**
 * Whether `directory` is the session directory of `accountId` (null: signed out) under some root: what the window hands
 * an account process, and the only directory a machine record adopts rows from.
 */
export function isAccountSessionDir(directory: string, accountId: string | null): boolean {
  return directory === sessionDataDirFor(dirname(dirname(directory)), accountId)
}
