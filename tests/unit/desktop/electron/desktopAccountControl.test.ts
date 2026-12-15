import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followDesktopControl, grantIfSignedOut, reportServingToWindow } from '../../../../apps/desktop/electron/server/desktop-account-control'

const serving = Promise.resolve({ ready: true as const, socket: '/run/pty-attach.sock', deviceId: 'device-a' })

async function* lines(...values: string[]): AsyncGenerator<string> { for (const value of values) yield value }

// The account process stops itself through its own stop, never a signal to itself: on Windows process.kill(own pid) is
// TerminateProcess(1), which skipped every handler and left the process with exit code 1 where Mac and Linux exit 143.
describe('the desktop account process control channel', () => {
  let dir = ''
  afterEach(() => { vi.restoreAllMocks(); if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

  it('stops through the process stop when the window closes the channel', async () => {
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines(), '/nowhere', stop, new Promise(() => undefined))
    expect(stop).toHaveBeenCalledOnce()
    expect(kill).not.toHaveBeenCalled()
  })

  it('signs out in its own directory, then stops the same way', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines('{"op":"sign-out"}'), dir, stop, serving)
    expect(fs.existsSync(path.join(dir, 'server-session.enc'))).toBe(false)
    expect(fs.readdirSync(dir).some((name) => name.includes('signed-out'))).toBe(true)
    expect(stop).toHaveBeenCalledOnce()
    expect(kill).not.toHaveBeenCalled()
  })

  // A sign-out while the sign-in grant is still being redeemed would be undone by the redemption writing the session back.
  it('holds a sign-out until the process serves, then signs out', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    const stop = vi.fn()
    const ready = Promise.withResolvers<{ ready: true; socket: string; deviceId: string }>()
    const following = followDesktopControl(lines('{"op":"sign-out"}'), dir, stop, ready.promise)
    await new Promise((resolve) => setImmediate(resolve))
    // The redemption finishes now and writes its session: the sign-out has not run yet, so it is not undone.
    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'redeemed')
    expect(stop).not.toHaveBeenCalled()
    ready.resolve({ ready: true, socket: '/run/pty-attach.sock', deviceId: 'device-a' })
    await following
    expect(fs.existsSync(path.join(dir, 'server-session.enc'))).toBe(false)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('reports to the window whether it serves', async () => {
    const lines: string[] = []
    await reportServingToWindow(serving, (line) => lines.push(line))
    await reportServingToWindow(Promise.resolve({ ready: false, error: 'EADDRINUSE' }), (line) => lines.push(line))
    expect(lines).toEqual(['{"event":"ready","socket":"/run/pty-attach.sock","deviceId":"device-a"}\n', '{"event":"failed","error":"EADDRINUSE"}\n'])
  })

  it('refuses a command it does not know', async () => {
    const stop = vi.fn()
    await expect(followDesktopControl(lines('{"op":"reboot"}'), '/nowhere', stop, serving)).rejects.toThrow('unknown command reboot')
    expect(stop).not.toHaveBeenCalled()
  })

  // The window reads nothing in the account's directory (design §15.1): the process says when it needs a grant.
  it('asks the window for a grant only when no session is stored, and takes the next line as it', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const reports: string[] = []
    const control = lines('{"op":"grant","grant":"device-code-0123456789"}', '{"op":"sign-out"}')
    await expect(grantIfSignedOut(control, dir, (line) => reports.push(line))).resolves.toBe('device-code-0123456789')
    expect(reports).toEqual(['{"event":"needs-grant"}\n'])
    expect((await control.next()).value).toBe('{"op":"sign-out"}')

    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    await expect(grantIfSignedOut(lines(), dir, (line) => reports.push(line))).resolves.toBeUndefined()
    expect(reports).toHaveLength(1)
  })

  it('has nothing to sign in for when the window goes before the grant, and refuses another line in its place', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    await expect(grantIfSignedOut(lines(), dir, () => undefined)).resolves.toBeNull()
    await expect(grantIfSignedOut(lines('{"op":"reboot"}'), dir, () => undefined)).rejects.toThrow('expected a grant, got reboot')
  })

  // The account signed out while the window was getting its grant: the sign-out comes in the grant's place.
  it('takes a sign-out in the grant\'s place: nothing is signed in, the signed-out mark is written', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    await expect(grantIfSignedOut(lines('{"op":"sign-out"}'), dir, () => undefined)).resolves.toBeNull()
    expect(fs.existsSync(path.join(dir, 'server-session.enc'))).toBe(false)
    expect(fs.readdirSync(dir).some((name) => name.includes('signed-out'))).toBe(true)
  })
})
