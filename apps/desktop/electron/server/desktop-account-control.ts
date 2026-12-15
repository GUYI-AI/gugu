import fs from 'node:fs'
import path from 'node:path'
import type { AccountReadiness } from '../account-ready'
import { SESSION_FILE, writeSignedOutMark } from './server-layout'

/**
 * The desktop account process's control channel after its first line: one command per line from the window. `sign-out`
 * removes this account's sign-in, leaving its sessions and data for the next sign-in (as logoutServerAccount), and stops
 * the process; the channel's end (the window is gone) stops it too. Both stop through `stop`, the process's own stop
 * (account-stop.ts), never a signal to itself.
 *
 * A sign-out takes effect once the process has said whether it is serving (`serving`, account-ready.ts): until then a
 * sign-in grant may still be being redeemed, and its redemption would write the session back after the sign-out removed
 * it. A sign-out sent earlier waits for that, then goes. The channel's end stops the process at once.
 */
export async function followDesktopControl(
  lines: AsyncIterator<string>,
  dataDir: string,
  stop: () => void,
  serving: Promise<AccountReadiness>,
): Promise<void> {
  for (let next = await lines.next(); !next.done; next = await lines.next()) {
    const command = JSON.parse(next.value) as { op?: unknown }
    if (command.op !== 'sign-out') throw new Error(`desktop-account: unknown command ${String(command.op)}`)
    await serving
    fs.rmSync(path.join(dataDir, SESSION_FILE), { force: true })
    writeSignedOutMark(dataDir, 'logout')
    break
  }
  stop()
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
 * grant needed; `null`: nothing to sign in for — the channel ended first (the window is gone), or the account signed out
 * before its grant came (a sign-out in the grant's place: no session is stored, the signed-out mark is written).
 */
export async function grantIfSignedOut(lines: AsyncIterator<string>, dataDir: string, write: (line: string) => void): Promise<string | null | undefined> {
  if (fs.existsSync(path.join(dataDir, SESSION_FILE))) return undefined
  write(`${JSON.stringify({ event: 'needs-grant' })}\n`)
  const next = await lines.next()
  if (next.done) return null
  const command = JSON.parse(next.value) as { op?: unknown; grant?: unknown }
  if (command.op === 'sign-out') {
    writeSignedOutMark(dataDir, 'logout')
    return null
  }
  if (command.op !== 'grant' || typeof command.grant !== 'string') throw new Error(`desktop-account: expected a grant, got ${String(command.op)}`)
  return command.grant
}
