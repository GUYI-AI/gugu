import fs from 'node:fs'
import path from 'node:path'
import type { AccountReadiness } from '../account-ready'
import { removeStoredSession, SESSION_FILE, writeSignedOutMark } from './server-layout'
import { ifPresent, signOutRecordBeside, storedPathPresent } from './stored-path'
import { isAccountSessionDir } from '../../shared/session-layout'

/**
 * The control channel without the window's `{ op: 'appearance', appearance }` lines, each taken as it is read
 * (foundation/window-appearance.ts). The window may send one at any time, also while this process waits for its grant.
 */
export async function* takingAppearance(lines: AsyncIterator<string>, take: (appearance: unknown) => void): AsyncGenerator<string, void> {
  for (let next = await lines.next(); !next.done; next = await lines.next()) {
    const { op, appearance } = JSON.parse(next.value) as { op?: unknown; appearance?: unknown }
    if (op === 'appearance') take(appearance)
    else yield next.value
  }
}

/** What the window asks of its account process, and how this process answers each. */
export type DesktopControlAnswers = {
  /** A fresh sign-in for the window's page of this account (design §2). */
  'page-sign-in': () => Promise<{ accessToken: string; refreshToken: string }>
  /** A voice call of one of its sessions (account-ready.ts VoiceCallAnnouncement), and whether the session took it. */
  'voice-call': (command: object) => Promise<{ delivered: boolean }>
  /** The computer was asleep (the command's `since`, `until`, `source`). */
  'device-slept': (command: object) => Promise<object>
  /** The computer woke up. */
  'host-resumed': () => Promise<object>
  /** Something changed in the window (account-ready.ts WindowNotice, the command's `value`). */
  'window-notice': (command: object) => Promise<object>
}

/**
 * The desktop account process's control channel after its first line (and its grant). Its commands are `{ op, id }`, the
 * `op`s of DesktopControlAnswers, each answered on the report channel as `{ event: op, id, …answer }` or
 * `{ event: op, id, error }`. Any other line is an error. Its end (the window stopping this account, or gone) stops the process through `stop`, the
 * process's own stop (account-stop.ts), never a signal to itself.
 */
export async function followDesktopControl(lines: AsyncIterator<string>, stop: () => void,
  answers: DesktopControlAnswers, write: (line: string) => void): Promise<void> {
  for (;;) {
    const next = await lines.next()
    if (next.done) return stop()
    const command = JSON.parse(next.value) as { op?: unknown; id?: unknown }
    const op = command.op
    if (typeof op !== 'string' || !Object.hasOwn(answers, op) || typeof command.id !== 'string') throw new Error(`desktop-account: unknown command ${String(op)}`)
    const id = command.id
    void answers[op as keyof DesktopControlAnswers](command).then(
      (answer) => write(`${JSON.stringify({ event: op, id, ...answer })}\n`),
      (error: unknown) => write(`${JSON.stringify({ event: op, id, error: error instanceof Error ? error.message : String(error) })}\n`))
  }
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
 * holding the account's lock: a server or account process of the account holds it while it runs (and refuses it here),
 * and every other writer of the sign-in comes through here too — a login publishing it, a logout, an uninstall or a
 * sign-out process removing it — so none writes between another's check and its change. False: it was not as decided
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

/**
 * The sign-out process (first line `signOut: true` with the sign-out's `generation`): a process of the account as its
 * account process is (the account process takes the lock before it writes a grant). It removes the sign-in only if the
 * window's record of that sign-out is still there with that generation. A stale one — the record gone because a later
 * window finished the sign-out and signed in again, or replaced by a later sign-out — removes nothing.
 */
export function signOutAlone(dataDir: string, generation: string, lock: AccountLock): void {
  changeSignInUnderLock(dataDir, lock, () => ifPresent(() => fs.readFileSync(signOutRecordBeside(dataDir), 'utf8')) === generation, () => signOutStored(dataDir))
}

/**
 * What the account process tells the window, one JSON line each on its report channel (file descriptor 3; stdout and
 * stderr are its log): `needs-grant` (grantIfSignedOut) before it serves, then `ready` once it serves (with its socket),
 * `failed` if it cannot; `device` (reportDeviceToWindow) once its device row is known; `unread` (reportUnreadToWindow) with
 * its unread badge, first and on each change.
 */
export function reportServingToWindow(serving: Promise<AccountReadiness>, write: (line: string) => void): Promise<void> {
  return serving.then((readiness) => write(`${JSON.stringify(readiness.ready
    ? { event: 'ready', socket: readiness.socket }
    : { event: 'failed', error: readiness.error })}\n`))
}

/** The account's unread badge, on the report channel: first, then on each change (server/account-unread.ts). */
export function reportUnreadToWindow(count: number, write: (line: string) => void): void {
  write(`${JSON.stringify({ event: 'unread', count })}\n`)
}

/** An error summary of this process (account-ready.ts reportAccountErrorSummary), on the report channel. */
export function reportErrorSummaryToWindow(summary: object, write: (line: string) => void): void {
  write(`${JSON.stringify({ event: 'error-summary', summary })}\n`)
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
 * The window's first line: `{ account, directory, appearance }` for the account's process, or `{ account, directory, signOut: true,
 * generation }` for its sign-out process. `directory` must be the account's session directory (shared/session-layout.ts).
 */
export function parseDesktopAccountInput(line: string): { account: string; directory: string; signOut: { generation: string } } | { account: string; directory: string; signOut: null; appearance: unknown } {
  const input = JSON.parse(line) as Record<string, unknown>
  if (typeof input.account !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.account)) throw new Error('desktop-account: no account id')
  const directory = input.directory
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || !isAccountSessionDir(directory, input.account)) {
    throw new Error('desktop-account: the directory is not the account\'s session directory')
  }
  if (input.signOut === true) {
    if (typeof input.generation !== 'string' || !input.generation) throw new Error('desktop-account: a sign-out names its generation')
    return { account: input.account, directory, signOut: { generation: input.generation } }
  }
  return { account: input.account, directory, signOut: null, appearance: input.appearance }
}
