import fs from 'node:fs'
import path from 'node:path'
import type { AccountReadiness } from '../account-ready'
import { SESSION_FILE, writeSignedOutMark } from './server-layout'

/**
 * The desktop account process's control channel after its first line (and its grant): no command is defined yet, so any
 * line is an error. Its end (the window stopping this account, or gone) stops the process through `stop`, the process's
 * own stop (account-stop.ts), never a signal to itself.
 */
export async function followDesktopControl(lines: AsyncIterator<string>, stop: () => void): Promise<void> {
  const next = await lines.next()
  if (!next.done) throw new Error(`desktop-account: unknown command ${String((JSON.parse(next.value) as { op?: unknown }).op)}`)
  stop()
}

/**
 * The sign-out (first line `signOut: true`), run once this account's process has stopped: removes the account's
 * sign-in, leaving its sessions and data for the next sign-in (as logoutServerAccount). Nothing else runs, so nothing
 * can write the sign-in back.
 */
export function signOutStored(dataDir: string): void {
  fs.rmSync(path.join(dataDir, SESSION_FILE), { force: true })
  writeSignedOutMark(dataDir, 'logout')
}

/**
 * What the account process tells the window, one JSON line each on its report channel (file descriptor 3; stdout and
 * stderr are its log): `needs-grant` (grantIfSignedOut) before it serves, then `ready` once it serves (with its socket
 * and its device id),
 * `failed` if it cannot.
 */
export function reportServingToWindow(serving: Promise<AccountReadiness>, write: (line: string) => void): Promise<void> {
  return serving.then((readiness) => write(`${JSON.stringify(readiness.ready
    ? { event: 'ready', socket: readiness.socket, deviceId: readiness.deviceId }
    : { event: 'failed', error: readiness.error })}\n`))
}

/**
 * When this account has no session of its own yet (none stored in its directory), the process asks the window
 * (`needs-grant`) and the window's next line is `{ op: 'grant', grant }`: an approved sign-in request to redeem. The
 * window looks into nothing of this account's directory to know (design §15.1). `undefined`: a session is stored, no
 * grant needed; `null`: nothing to sign in for — the channel ended first (the window stopped this account, or is gone).
 */
export async function grantIfSignedOut(lines: AsyncIterator<string>, dataDir: string, write: (line: string) => void): Promise<string | null | undefined> {
  if (fs.existsSync(path.join(dataDir, SESSION_FILE))) return undefined
  write(`${JSON.stringify({ event: 'needs-grant' })}\n`)
  const next = await lines.next()
  if (next.done) return null
  const command = JSON.parse(next.value) as { op?: unknown; grant?: unknown }
  if (command.op !== 'grant' || typeof command.grant !== 'string') throw new Error(`desktop-account: expected a grant, got ${String(command.op)}`)
  return command.grant
}
