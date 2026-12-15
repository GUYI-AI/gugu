import fs from 'node:fs'
import path from 'node:path'
import { replaceMachineFacts } from '../foundation/machine-facts'
import type { AccountReadiness } from '../account-ready'
import { removeStoredSession, SESSION_FILE, writeSignedOutMark } from './server-layout'
import { ifPresent, signOutRecordBeside, storedPathPresent } from '../foundation/server/stored-path'

/**
 * After the initial facts and any grant, each line replaces all machine facts. The end of the channel stops
 * the process through its own stop (account-stop.ts), never a signal to itself.
 */
export async function followDesktopControl(lines: AsyncIterator<string>, stop: () => void): Promise<void> {
  for (let next = await lines.next(); !next.done; next = await lines.next()) {
    const command = JSON.parse(next.value) as { op?: unknown; facts?: unknown }
    if (command.op !== 'facts') throw new Error(`desktop-account: unknown command ${String(command.op)}`)
    replaceMachineFacts(command.facts)
  }
  stop()
}

/**
 * The sign-out (first line `signOut: true`), run once this account's process has stopped: removes the account's
 * sign-in, leaving its sessions and data for the next sign-in (as logoutServerAccount). Nothing else runs, so nothing
 * can write the sign-in back.
 */
export function signOutStored(dataDir: string): void {
  removeStoredSession(dataDir)
  writeSignedOutMark(dataDir, 'logout')
}

/**
 * The sign-out process (first line `signOut: true` with the sign-out's `generation`): a process of the account as its
 * account process is. Holding the account's lock (refused while a process of the account holds it — the account process
 * takes it before it writes a grant), it removes the sign-in only if the window's record of that sign-out is still there
 * with that generation. A stale one — the record gone because a later window finished the sign-out and signed in again,
 * or replaced by a later sign-out — removes nothing, decided under the lock from that record alone.
 */
export function signOutAlone(dataDir: string, generation: string, lock: { acquire(dataDir: string): boolean; release(): void }): void {
  // No directory, no sign-in stored in it.
  if (!storedPathPresent(dataDir)) return
  if (!lock.acquire(dataDir)) throw new Error('desktop-account: the account is running, so its sign-in was not removed')
  try {
    if (ifPresent(() => fs.readFileSync(signOutRecordBeside(dataDir), 'utf8')) === generation) signOutStored(dataDir)
  } finally {
    lock.release()
  }
}

/**
 * What the account process tells the window, one JSON line each on its report channel (file descriptor 3; stdout and
 * stderr are its log): `needs-grant` (grantIfSignedOut) before it serves, then `ready` once it serves (with its socket),
 * `failed` if it cannot; `device` (reportDeviceToWindow) once its device row is known.
 */
export function reportServingToWindow(serving: Promise<AccountReadiness>, write: (line: string) => void): Promise<void> {
  return serving.then((readiness) => write(`${JSON.stringify(readiness.ready
    ? { event: 'ready', socket: readiness.socket }
    : { event: 'failed', error: readiness.error })}\n`))
}

/** The account's device row, on the report channel, once known (account-ready.ts reportAccountDevice). */
export function reportDeviceToWindow(deviceId: string, write: (line: string) => void): void {
  write(`${JSON.stringify({ event: 'device', deviceId })}\n`)
}

/**
 * When this account has no session of its own yet (none stored in its directory), the process asks the window
 * (`needs-grant`) and the window's next line is `{ op: 'grant', grant }`: an approved sign-in request to redeem. The
 * window looks into nothing of this account's directory to know (design §15.1). `undefined`: a session is stored, no
 * grant needed; `null`: nothing to sign in for — the channel ended first (the window stopped this account, or is gone).
 */
export async function grantIfSignedOut(lines: AsyncIterator<string>, dataDir: string, write: (line: string) => void): Promise<string | null | undefined> {
  if (storedPathPresent(path.join(dataDir, SESSION_FILE))) return undefined
  write(`${JSON.stringify({ event: 'needs-grant' })}\n`)
  const next = await lines.next()
  if (next.done) return null
  const command = JSON.parse(next.value) as { op?: unknown; grant?: unknown }
  if (command.op !== 'grant' || typeof command.grant !== 'string') throw new Error(`desktop-account: expected a grant, got ${String(command.op)}`)
  return command.grant
}

/**
 * The window's first line: `{ account, directory, key, facts }` for the account's process, or `{ account, directory,
 * signOut: true, generation }` for its sign-out process (`key` null: it opens nothing, so it needs none). `directory` must be the
 * account's own, `<userData>/accounts/<account>`.
 */
export function parseDesktopAccountInput(line: string): { account: string; directory: string } & ({ key: string } | { key: null; generation: string }) {
  const input = JSON.parse(line) as Record<string, unknown>
  if (typeof input.account !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.account)) throw new Error('desktop-account: no account id')
  const directory = input.directory
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || path.basename(directory) !== input.account
    || path.basename(path.dirname(directory)) !== 'accounts') throw new Error('desktop-account: the directory is not <userData>/accounts/<account>')
  if (input.signOut === true) {
    if (typeof input.generation !== 'string' || !input.generation) throw new Error('desktop-account: a sign-out names its generation')
    return { account: input.account, directory, key: null, generation: input.generation }
  }
  if (typeof input.key !== 'string') throw new Error('desktop-account: no secret key')
  replaceMachineFacts(input.facts)
  return { account: input.account, directory, key: input.key }
}
