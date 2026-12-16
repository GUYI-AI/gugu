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

export function sessionDataDirFor(root: string, accountId: string | null): string {
  if (accountId !== null && (accountId === 'signed-out' || !/^[A-Za-z0-9-]{1,64}$/.test(accountId))) throw new Error(`not an account id: ${accountId}`)
  return join(root, 'accounts', accountId ?? 'signed-out')
}

/**
 * A directory shaped like an account's session directory (`<root>/accounts/<id>`) is that account's alone: only the
 * desktop's process for that account opens it, once the window made it. No other process takes it as its data
 * directory, since taking it would make it (bypassing its root's lock) or nest a root inside it.
 */
export function refuseAccountDirAsUserData(directory: string): void {
  if (basename(dirname(resolve(directory))) === 'accounts') throw new Error(`${directory} is an account's session directory; only that account's own process opens it, and nothing else takes it as its data directory`)
}

/** Whether `directory` is the account's session directory under some root: what the window hands an account process. */
export function isAccountSessionDir(directory: string, accountId: string): boolean {
  return directory === sessionDataDirFor(dirname(dirname(directory)), accountId)
}
