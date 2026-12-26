import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followDesktopControl, grantIfSignedOut, takingNotices, parseDesktopAccountInput, reportDeviceToWindow, reportServingToWindow, signOutAlone, signOutStored } from '../../../../apps/desktop/electron/server/desktop-account-control'

const serving = Promise.resolve({ ready: true as const, socket: '/run/pty-attach.sock' })

async function* lines(...values: string[]): AsyncGenerator<string> { for (const value of values) yield value }

const answers = {
  'page-sign-in': async () => ({ accessToken: 'a', refreshToken: 'r' }),
  'voice-call': async () => ({ delivered: true }), 'device-slept': async () => ({}), 'host-resumed': async () => ({}),
  'busy-sessions': async () => ({ sessions: [] }), 'stop-terminals': async () => ({ running: null }),
}

// The account process stops itself through its own stop, never a signal to itself: on Windows process.kill(own pid) is
// TerminateProcess(1), which skipped every handler and left the process with exit code 1 where Mac and Linux exit 143.
describe('the desktop account process control channel', () => {
  let dir = ''
  afterEach(() => { vi.restoreAllMocks(); if (dir) fs.rmSync(dir, { recursive: true, force: true }) })

  it('stops through the process stop when the window closes the channel', async () => {
    const kill = vi.spyOn(process, 'kill')
    const stop = vi.fn()
    await followDesktopControl(lines(), stop, answers, () => {})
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

  // Review (rounds 4, 5): the sign-out process is a process of the account: it removes the sign-in holding the account's
  // lock, and refuses while an account process holds it (which it does from before any grant is written).
  it('signs out holding the account lock, and refuses while the account runs', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const account = path.join(dir, 'accounts', 'acct-a')
    const stored = path.join(account, 'server-session.enc')
    const lock = { held: true, acquire: vi.fn(() => !lock.held), release: vi.fn() }
    fs.mkdirSync(account, { recursive: true }); fs.mkdirSync(path.join(dir, 'account-sign-outs'))
    fs.writeFileSync(stored, 'x'); fs.writeFileSync(path.join(dir, 'account-sign-outs', 'acct-a'), 'g1')
    expect(() => signOutAlone(account, 'g1', lock)).toThrow('The account is running')
    expect(fs.existsSync(stored)).toBe(true)
    lock.held = false
    signOutAlone(account, 'g1', lock)
    expect(fs.existsSync(stored)).toBe(false)
    expect(lock.acquire).toHaveBeenLastCalledWith(account)
    expect(lock.release).toHaveBeenCalledOnce()
    expect(() => signOutAlone(path.join(dir, 'accounts', 'never-ran'), 'g1', lock)).not.toThrow()
  })

  // Review (round 6): a sign-out held up before the lock is stale once a later window finished it and signed in again
  // (the record gone) or the account signed out again (another generation): under the lock it removes nothing.
  it('removes nothing for a sign-out whose record is gone or of another generation', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const account = path.join(dir, 'accounts', 'acct-a')
    const stored = path.join(account, 'server-session.enc')
    const record = path.join(dir, 'account-sign-outs', 'acct-a')
    const lock = { acquire: vi.fn(() => true), release: vi.fn() }
    fs.mkdirSync(account, { recursive: true }); fs.writeFileSync(stored, 'the new sign-in')
    signOutAlone(account, 'g1', lock)
    expect(fs.readFileSync(stored, 'utf8')).toBe('the new sign-in')
    fs.mkdirSync(path.dirname(record)); fs.writeFileSync(record, 'g2')
    signOutAlone(account, 'g1', lock)
    expect(fs.readFileSync(stored, 'utf8')).toBe('the new sign-in')
    expect(fs.readdirSync(account).some((name) => name.includes('signed-out'))).toBe(false)
  })

  // Review (round 5): whether the account's directory or its sign-in is there, and their removal, take only ENOENT as
  // absence; a path that cannot be searched is an error, never "signed out".
  it('fails a sign-out whose directory cannot be searched, instead of passing it as done', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const notADirectory = path.join(dir, 'file')
    fs.writeFileSync(notADirectory, 'x')
    const lock = { acquire: vi.fn(() => true), release: vi.fn() }
    expect(() => signOutAlone(path.join(notADirectory, 'account'), 'g1', lock)).toThrow(/ENOTDIR/)
    expect(() => signOutStored(path.join(notADirectory, 'account'))).toThrow(/ENOTDIR/)
  })

  it('reports to the window whether it serves', async () => {
    const lines: string[] = []
    await reportServingToWindow(serving, (line) => lines.push(line))
    await reportServingToWindow(Promise.resolve({ ready: false, error: 'EADDRINUSE' }), (line) => lines.push(line))
    reportDeviceToWindow('device-a', (line) => lines.push(line))
    expect(lines).toEqual(['{"event":"ready","socket":"/run/pty-attach.sock"}\n', '{"event":"failed","error":"EADDRINUSE"}\n', '{"event":"device","deviceId":"device-a"}\n'])
  })

  it('refuses any other command: a sign-out is no command of a running process', async () => {
    const stop = vi.fn()
    await expect(followDesktopControl(lines('{"op":"sign-out"}'), stop, answers, () => {}))
      .rejects.toThrow('unknown command sign-out')
    expect(stop).not.toHaveBeenCalled()
  })

  it('hands a command\'s own fields to its answer', async () => {
    const written: string[] = []
    const voice = vi.fn(async (_command: object) => ({ delivered: false }))
    await followDesktopControl(lines('{"op":"voice-call","id":"one","sessionId":"s","active":true,"callId":"c"}'), vi.fn(), { ...answers, 'voice-call': voice }, line => { written.push(line) })
    await vi.waitFor(() => expect(written).toEqual(['{"event":"voice-call","id":"one","delivered":false}\n']))
    expect(voice).toHaveBeenCalledWith({ op: 'voice-call', id: 'one', sessionId: 's', active: true, callId: 'c' })
  })

  // Design §2: the window's page of this account no longer renews its kept sign-in; this process grants a fresh one.
  it('answers a page sign-in on the report channel by its id, a failure as its error', async () => {
    const written: string[] = []
    let calls = 0
    const pageSignIn = async () => { calls += 1; if (calls === 2) throw new Error('grant refused'); return { accessToken: 'fresh-access', refreshToken: 'fresh-refresh' } }
    await followDesktopControl(lines('{"op":"page-sign-in","id":"one"}', '{"op":"page-sign-in","id":"two"}'), vi.fn(), { ...answers, 'page-sign-in': pageSignIn }, line => { written.push(line) })
    await vi.waitFor(() => expect(written).toHaveLength(2))
    expect(written.map(line => JSON.parse(line))).toEqual([
      { event: 'page-sign-in', id: 'one', accessToken: 'fresh-access', refreshToken: 'fresh-refresh' },
      { event: 'page-sign-in', id: 'two', error: 'grant refused' },
    ])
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

  // The window can be drawn differently at any time, also while this process waits (offline) for its grant.
  it('takes what the window is drawn in wherever it comes, never as the grant or a command', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-control-'))
    const taken: unknown[] = [], answered: unknown[] = [], stop = vi.fn()
    const dark = { locale: 'en-US', dark: true }, light = { locale: 'zh-CN', dark: false }
    const control = takingNotices(lines(JSON.stringify({ op: 'appearance', appearance: dark }), '{"op":"grant","grant":"device-code-0123456789"}',
      '{"op":"keys","id":"k1","result":"opened"}', JSON.stringify({ op: 'appearance', appearance: light })), { appearance: appearance => taken.push(appearance), keys: answer => answered.push(answer) })
    await expect(grantIfSignedOut(control, dir, () => undefined)).resolves.toBe('device-code-0123456789')
    expect(taken).toEqual([dark])
    await followDesktopControl(control, stop, answers, () => {})
    expect(taken).toEqual([dark, light])
    expect(answered).toEqual([{ op: 'keys', id: 'k1', result: 'opened' }])
    expect(stop).toHaveBeenCalledOnce()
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

  it('reads the window\'s first line: an account process, or a sign-out process with its generation', () => {
    const directory = path.join(os.tmpdir(), 'userData', 'accounts', 'acct-a')
    expect(parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, appearance: { locale: 'en-US', dark: true } }))).toEqual({ account: 'acct-a', directory, signOut: null, appearance: { locale: 'en-US', dark: true } })
    expect(parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, signOut: true, generation: 'g1' }))).toEqual({ account: 'acct-a', directory, signOut: { generation: 'g1' } })
    expect(() => parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory, signOut: true }))).toThrow('names its generation')
    expect(() => parseDesktopAccountInput(JSON.stringify({ account: 'acct-a', directory: path.join(os.tmpdir(), 'elsewhere', 'acct-a'), signOut: true }))).toThrow('not the account\'s session directory')
  })
})
