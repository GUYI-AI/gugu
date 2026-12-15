import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followDesktopControl, grantIfSignedOut, parseDesktopAccountInput, reportDeviceToWindow, reportServingToWindow, signOutAlone, signOutStored } from '../../../../apps/desktop/electron/server/desktop-account-control'

const serving = Promise.resolve({ ready: true as const, socket: '/run/pty-attach.sock' })

async function* lines(...values: string[]): AsyncGenerator<string> { for (const value of values) yield value }

// The account process stops itself through its own stop, never a signal to itself: on Windows process.kill(own pid) is
// TerminateProcess(1), which skipped every handler and left the process with exit code 1 where Mac and Linux exit 143.
describe('the desktop account process control channel', () => {
  let dir = ''
  afterEach(() => { vi.restoreAllMocks(); if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

  it('stops through the process stop when the window closes the channel', async () => {
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines(), stop)
    expect(stop).toHaveBeenCalledOnce()
    expect(kill).not.toHaveBeenCalled()
  })

  // The sign-out process (first line signOut: true), run once the account's own process has stopped.
  it('signs out in its own directory, leaving the sessions and data', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    fs.writeFileSync(path.join(dir, 'server-session.enc.next'), 'renewed')
    fs.writeFileSync(path.join(dir, 'gugu.db'), 'data')
    signOutStored(dir)
    expect(fs.existsSync(path.join(dir, 'server-session.enc'))).toBe(false)
    // The renewal slot may hold the newer tokens: it goes too.
    expect(fs.existsSync(path.join(dir, 'server-session.enc.next'))).toBe(false)
    expect(fs.readdirSync(dir).some((name) => name.includes('signed-out'))).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'gugu.db'), 'utf8')).toBe('data')
  })

  // Review (round 4): the sign-out process is a process of the account: it holds the account's lock while it removes the
  // sign-in (refusing while an account process holds it), and removes nothing once its window is gone.
  it('signs out holding the account lock, refuses while the account runs, and removes nothing once its window is gone', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const stored = path.join(dir, 'server-session.enc')
    const lock = { held: false, acquire: vi.fn(() => !lock.held), release: vi.fn() }
    fs.writeFileSync(stored, 'x')
    await expect(signOutAlone(dir, async () => true, lock)).resolves.toBe('stopped')
    expect(fs.existsSync(stored)).toBe(true)
    expect(lock.acquire).not.toHaveBeenCalled()
    lock.held = true
    await expect(signOutAlone(dir, async () => false, lock)).rejects.toThrow('the account is running')
    expect(fs.existsSync(stored)).toBe(true)
    lock.held = false
    await expect(signOutAlone(dir, async () => false, lock)).resolves.toBe('signed-out')
    expect(fs.existsSync(stored)).toBe(false)
    expect(lock.acquire).toHaveBeenLastCalledWith(dir)
    expect(lock.release).toHaveBeenCalledOnce()
    await expect(signOutAlone(path.join(dir, 'never-ran'), async () => false, lock)).resolves.toBe('signed-out')
  })

  it('reports to the window whether it serves', async () => {
    const lines: string[] = []
    await reportServingToWindow(serving, (line) => lines.push(line))
    await reportServingToWindow(Promise.resolve({ ready: false, error: 'EADDRINUSE' }), (line) => lines.push(line))
    reportDeviceToWindow('device-a', (line) => lines.push(line))
    expect(lines).toEqual(['{"event":"ready","socket":"/run/pty-attach.sock"}\n', '{"event":"failed","error":"EADDRINUSE"}\n', '{"event":"device","deviceId":"device-a"}\n'])
  })

  it('refuses a sign-out command in a running process', async () => {
    const stop = vi.fn()
    await expect(followDesktopControl(lines('{"op":"sign-out"}'), stop)).rejects.toThrow('unknown command sign-out')
    expect(stop).not.toHaveBeenCalled()
  })

  // The window reads nothing in the account's directory (design §15.1): the process says when it needs a grant.
  it('asks the window for a grant only when no session is stored, and takes the next line as it', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const reports: string[] = []
    const control = lines('{"op":"grant","grant":"device-code-0123456789"}', '{"op":"next"}')
    await expect(grantIfSignedOut(control, dir, (line) => reports.push(line))).resolves.toBe('device-code-0123456789')
    expect(reports).toEqual(['{"event":"needs-grant"}\n'])
    expect((await control.next()).value).toBe('{"op":"next"}')

    fs.writeFileSync(path.join(dir, 'server-session.enc'), 'x')
    await expect(grantIfSignedOut(lines(), dir, (line) => reports.push(line))).resolves.toBeUndefined()
    expect(reports).toHaveLength(1)
  })

  it('has nothing to sign in for when the window goes before the grant, and refuses another line in its place', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    await expect(grantIfSignedOut(lines(), dir, () => undefined)).resolves.toBeNull()
    await expect(grantIfSignedOut(lines('{"op":"reboot"}'), dir, () => undefined)).rejects.toThrow('expected a grant, got reboot')
  })

  it('takes no sign-out in the grant\'s place: the window stops the process instead', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    await expect(grantIfSignedOut(lines('{"op":"sign-out"}'), dir, () => undefined)).rejects.toThrow('expected a grant, got sign-out')
  })

  it('reads the window\'s first line: an account process with its key, or a sign-out process that needs none', () => {
    const directory = path.join(os.tmpdir(), 'userData', 'accounts', 'acct-a')
    const facts = { hostDependencies: {}, deviceActions: null }
    expect(parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, key: 'k', facts }))).toEqual({ account: 'acct-a', directory, key: 'k' })
    expect(() => parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, key: 'k' }))).toThrow('invalid machine facts')
    expect(parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, signOut: true }))).toEqual({ account: 'acct-a', directory, key: null })
    expect(() => parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory }))).toThrow('no secret key')
    expect(() => parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory: path.join(os.tmpdir(), 'elsewhere', 'acct-a'), signOut: true }))).toThrow('not <userData>/accounts')
  })
})
