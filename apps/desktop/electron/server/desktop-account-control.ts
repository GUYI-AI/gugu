import fs from 'node:fs'
import path from 'node:path'
import { writeSignedOutMark } from './server-layout'

/**
 * The desktop account process's control channel after its first line: one command per line from the window. `sign-out`
 * removes this account's sign-in, leaving its sessions and data for the next sign-in (as logoutServerAccount), and stops
 * the process; the channel's end (the window is gone) stops it too. Both stop through `stop`, the process's own stop
 * (account-stop.ts), never a signal to itself.
 */
export async function followDesktopControl(lines: AsyncIterator<string>, dataDir: string, stop: () => void): Promise<void> {
  for (let next = await lines.next(); !next.done; next = await lines.next()) {
    const command = JSON.parse(next.value) as { op?: unknown }
    if (command.op !== 'sign-out') throw new Error(`desktop-account: unknown command ${String(command.op)}`)
    fs.rmSync(path.join(dataDir, 'server-session.enc'), { force: true })
    writeSignedOutMark(dataDir, 'logout')
    break
  }
  stop()
}
