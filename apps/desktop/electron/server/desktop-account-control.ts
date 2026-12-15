import fs from 'node:fs'
import path from 'node:path'
import type { AccountReadiness } from '../account-ready'
import { writeSignedOutMark } from './server-layout'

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
    fs.rmSync(path.join(dataDir, 'server-session.enc'), { force: true })
    writeSignedOutMark(dataDir, 'logout')
    break
  }
  stop()
}

/**
 * What the account process tells the window, one JSON line each on its report channel (file descriptor 3; stdout and
 * stderr are its log). `ready` once it serves (with its socket), `failed` if it cannot.
 */
export function reportServingToWindow(serving: Promise<AccountReadiness>, write: (line: string) => void): Promise<void> {
  return serving.then((readiness) => write(`${JSON.stringify(readiness.ready
    ? { event: 'ready', socket: readiness.socket }
    : { event: 'failed', error: readiness.error })}\n`))
}
