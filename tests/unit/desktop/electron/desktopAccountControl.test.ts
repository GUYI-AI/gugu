import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followDesktopControl } from '../../../../apps/desktop/electron/server/desktop-account-control'

async function* lines(...values: string[]): AsyncGenerator<string> { for (const value of values) yield value }

// The account process stops itself through its own stop, never a signal to itself: on Windows process.kill(own pid) is
// TerminateProcess(1), which skipped every handler and left the process with exit code 1 where Mac and Linux exit 143.
describe('the desktop account process control channel', () => {
  let dir = ''
  afterEach(() => { vi.restoreAllMocks(); if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

  it('stops through the process stop when the window closes the channel', async () => {
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines(), '/nowhere', stop)
    expect(stop).toHaveBeenCalledOnce()
    expect(kill).not.toHaveBeenCalled()
  })

  it('signs out in its own directory, then stops the same way', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines('{"op":"sign-out"}'), dir, stop)
    expect(fs.existsSync(path.join(dir, 'server-session.enc'))).toBe(false)
    expect(fs.readdirSync(dir).some((name) => name.includes('signed-out'))).toBe(true)
    expect(stop).toHaveBeenCalledOnce()
    expect(kill).not.toHaveBeenCalled()
  })

  it('refuses a command it does not know', async () => {
    const stop = vi.fn()
    await expect(followDesktopControl(lines('{"op":"reboot"}'), '/nowhere', stop)).rejects.toThrow('unknown command reboot')
    expect(stop).not.toHaveBeenCalled()
  })
})
