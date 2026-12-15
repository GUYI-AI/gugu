import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import { AccountProcessStoppedError, accountDirectory, createAccountProcesses, type AccountProcessesDeps } from '../../../../apps/desktop/electron/account-process/account-processes'

// A stand-in for the server entry's `desktop-account` command, speaking its protocol: the first stdin line; a sign-out
// process (`signOut: true`) removes the stored sign-in, writes the mark and exits 0 (FAKE_SIGNOUT_CODE otherwise);
// `needs-grant` on file descriptor 3 when no sign-in is stored and the grant as the next line; then `ready` (or `failed`,
// FAKE_FAIL), after FAKE_REPORT_MS. No command follows; the end of stdin stops it (143), FAKE_STOP_MS later, or never
// (FAKE_IGNORE_EOF: it is killed).
const FAKE_SERVER = `
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline')
let input = null, waitingGrant = false
const session = () => path.join(input.directory, 'server-session.enc')
const serve = () => setTimeout(() => {
  fs.writeSync(3, JSON.stringify(process.env.FAKE_FAIL ? { event: 'failed', error: 'EADDRINUSE' } : { event: 'ready', socket: '/run/' + input.account + '.sock', deviceId: 'device-of-' + input.account + (process.env.FAKE_DEVICE_TAG || '') }) + '\\n')
}, Number(process.env.FAKE_REPORT_MS || 0))
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!input) {
    input = JSON.parse(line)
    fs.mkdirSync(input.directory, { recursive: true })
    if (process.env.FAKE_EXIT) process.exit(3)
    if (input.signOut) {
      fs.writeFileSync(path.join(input.directory, 'sign-out-line.json'), line)
      fs.rmSync(session(), { force: true })
      fs.writeFileSync(path.join(input.directory, 'signed-out.json'), '{}')
      process.exit(Number(process.env.FAKE_SIGNOUT_CODE || 0))
    }
    fs.writeFileSync(path.join(input.directory, 'first-line.json'), line)
    fs.writeFileSync(path.join(input.directory, 'launch.json'), JSON.stringify({ argv: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE, home: process.env.GUGU_SERVER_HOME }))
    if (fs.existsSync(session())) return serve()
    waitingGrant = true
    return fs.writeSync(3, JSON.stringify({ event: 'needs-grant' }) + '\\n')
  }
  const command = JSON.parse(line)
  if (!waitingGrant || command.op !== 'grant') process.exit(4)
  waitingGrant = false
  fs.writeFileSync(session(), command.grant)
  serve()
}).on('close', () => {
  if (process.env.FAKE_IGNORE_EOF) return setInterval(() => undefined, 1000)
  setTimeout(() => process.exit(143), Number(process.env.FAKE_STOP_MS || 0))
})
`

const A = 'acct-a'
const B = 'acct-b'

let root: string
let deps: AccountProcessesDeps
let mints: number
let processes: ReturnType<typeof createAccountProcesses>

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'acct-'))
  const dist = path.join(root, 'dist')
  mkdirSync(dist)
  writeFileSync(path.join(dist, 'server-boot.cjs'), '')
  writeFileSync(path.join(dist, 'server.js'), FAKE_SERVER)
  mints = 0
  deps = {
    userData: path.join(root, 'userData'),
    distDir: dist,
    execPath: process.execPath,
    seal: { available: () => true, encrypt: (plain) => Buffer.from(`sealed:${plain}`), decrypt: (sealed) => sealed.toString().replace(/^sealed:/, '') },
    mintGrant: async () => { mints += 1; return { deviceCode: `grant-${mints}` } },
    log: { info: () => undefined, error: () => undefined },
    env: { ...process.env, FAKE_EXIT: '', FAKE_FAIL: '', FAKE_REPORT_MS: '', FAKE_DEVICE_TAG: '', FAKE_STOP_MS: '', FAKE_IGNORE_EOF: '', FAKE_SIGNOUT_CODE: '' },
    readyTimeoutMs: 10_000,
  }
  processes = createAccountProcesses(deps)
})

afterEach(async () => {
  await processes.stopAll()
  rmSync(root, { recursive: true, force: true })
})

const firstLine = (account: string) => JSON.parse(readFileSync(path.join(accountDirectory(deps.userData, account), 'first-line.json'), 'utf8'))

describe('account processes', () => {
  it('starts the account in its own directory with its sealed key, grants it when it asks, and is ready when it reports so', async () => {
    const running = await processes.ensure(A)
    expect(running.socket).toBe(`/run/${A}.sock`)
    const line = firstLine(A)
    expect(Object.keys(line).sort()).toEqual(['account', 'directory', 'key'])
    expect(line).toMatchObject({ account: A, directory: path.join(deps.userData, 'accounts', A) })
    expect(readFileSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'), 'utf8')).toBe('grant-1')
    expect(Buffer.from(line.key, 'base64')).toHaveLength(32)
    expect(readFileSync(path.join(deps.userData, 'account-keys', `${A}.enc`), 'utf8')).toBe(`sealed:${line.key}`)
    const launch = JSON.parse(readFileSync(path.join(accountDirectory(deps.userData, A), 'launch.json'), 'utf8'))
    expect(launch).toMatchObject({ argv: ['desktop-account'], runAsNode: '1', home: path.join(deps.userData, 'account-processes') })
  })

  it('reuses a running process, and restarts a stopped one with the same key and no new grant', async () => {
    const first = await processes.ensure(A)
    expect((await processes.ensure(A)).pid).toBe(first.pid)
    const key = firstLine(A).key
    await processes.stop(A)
    expect(processes.running()).toEqual([])
    const again = await processes.ensure(A)
    expect(again.pid).not.toBe(first.pid)
    expect(firstLine(A)).toEqual({ account: A, directory: path.join(deps.userData, 'accounts', A), key })
    expect(mints).toBe(1)
  })

  it('keeps each account in its own process', async () => {
    const [a, b] = await Promise.all([processes.ensure(A), processes.ensure(B)])
    expect(a.pid).not.toBe(b.pid)
    expect(processes.running().sort()).toEqual([A, B])
  })

  it('signs out once its process has stopped, in a process of its own; the window never touches the stored sign-in', async () => {
    await processes.ensure(A)
    const session = path.join(accountDirectory(deps.userData, A), 'server-session.enc')
    expect(existsSync(session)).toBe(true)
    await processes.signOut(A)
    expect(existsSync(session)).toBe(false)
    expect(processes.running()).toEqual([])
    expect(existsSync(accountDirectory(deps.userData, A))).toBe(true)
    const line = JSON.parse(readFileSync(path.join(accountDirectory(deps.userData, A), 'sign-out-line.json'), 'utf8'))
    expect(line).toEqual({ account: A, directory: path.join(deps.userData, 'accounts', A), signOut: true })
  })

  // Dot (P1-b): a process killed for outstaying its stop leaves its sign-in on disk; the sign-out still removes it.
  it('signs out a process that had to be killed', async () => {
    deps.env = { ...deps.env, FAKE_IGNORE_EOF: '1' }
    deps.stopTimeoutMs = 200
    const stubborn = createAccountProcesses(deps)
    await stubborn.ensure(A)
    await stubborn.signOut(A)
    expect(stubborn.running()).toEqual([])
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
  })

  it('says the account was not signed out when its sign-out process fails', async () => {
    await processes.ensure(A)
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '1' }
    await expect(processes.signOut(A)).rejects.toThrow('was not signed out: its sign-out exited with 1')
    expect(processes.running()).toEqual([])
  })

  it('closes an account: its process stops, then its directory and key go', async () => {
    await processes.ensure(A)
    await processes.close(A)
    expect(existsSync(accountDirectory(deps.userData, A))).toBe(false)
    expect(existsSync(path.join(deps.userData, 'account-keys', `${A}.enc`))).toBe(false)
  })

  it('fails loudly when the process exits before it serves, or reports that it cannot', async () => {
    deps.env = { ...deps.env, FAKE_EXIT: '1' }
    await expect(createAccountProcesses(deps).ensure(A)).rejects.toThrow('exited before it served')
    deps.env = { ...deps.env, FAKE_EXIT: '', FAKE_FAIL: '1' }
    await expect(createAccountProcesses(deps).ensure(B)).rejects.toThrow('cannot serve: EADDRINUSE')
  })

  it('fails loudly when the process asks for a grant the window cannot get', async () => {
    deps.mintGrant = async () => ({ error: 'notSignedIn' })
    await expect(createAccountProcesses(deps).ensure(A)).rejects.toThrow('no sign-in grant: notSignedIn')
  })

  it('stops a process still starting for a sign-out, which then clears the sign-in; the stop is no start failure', async () => {
    await processes.ensure(A)
    await processes.stop(A)
    const session = path.join(accountDirectory(deps.userData, A), 'server-session.enc')
    deps.env = { ...deps.env, FAKE_FAIL: '1', FAKE_REPORT_MS: '300' }
    const again = createAccountProcesses(deps)
    const starting = again.ensure(A)
    const signedOut = again.signOut(A)
    await expect(starting).rejects.toBeInstanceOf(AccountProcessStoppedError)
    await expect(signedOut).resolves.toBeUndefined()
    expect(existsSync(session)).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
    expect(again.running()).toEqual([])
  })

  it('signs out an account with no process, and one whose process cannot serve', async () => {
    await processes.ensure(B)
    await processes.stop(B)
    await expect(processes.signOut(B)).resolves.toBeUndefined()
    expect(existsSync(path.join(accountDirectory(deps.userData, B), 'server-session.enc'))).toBe(false)
    deps.env = { ...deps.env, FAKE_FAIL: '1' }
    const failing = createAccountProcesses(deps)
    await expect(failing.ensure(A)).rejects.toThrow('cannot serve')
    expect(failing.running()).toEqual([A])
    await expect(failing.signOut(A)).resolves.toBeUndefined()
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
    expect(failing.running()).toEqual([])
  })

  it('leaves no sign-in when the account signs out while the window is getting its grant', async () => {
    const minted = Promise.withResolvers<{ deviceCode: string }>()
    deps.mintGrant = () => minted.promise
    const signing = createAccountProcesses(deps)
    const starting = signing.ensure(A)
    await vi.waitFor(() => expect(existsSync(path.join(accountDirectory(deps.userData, A), 'first-line.json'))).toBe(true))
    const signedOut = signing.signOut(A)
    minted.resolve({ deviceCode: 'grant-late' })
    await expect(signedOut).resolves.toBeUndefined()
    await expect(starting).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
  })

  it('refuses without the system keychain', async () => {
    deps.seal = { ...deps.seal, available: () => false }
    await expect(createAccountProcesses(deps).ensure(A)).rejects.toThrow('keychain')
  })
})

describe('the window following its sign-in', () => {
  it('starts each account it signs in to, keeps the one before running, and signs out the current one', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    let signedIn: string | null = A
    const failures: unknown[] = []
    const host = createAccountProcessHost(processes, () => signedIn, (_account, error) => failures.push(error))
    await host.accountChanged()
    signedIn = B
    await host.accountChanged()
    expect(processes.running().sort()).toEqual([A, B])
    await host.accountChanged()
    signedIn = null
    await host.accountChanged()
    expect(processes.running()).toEqual([A])
    expect(existsSync(path.join(accountDirectory(deps.userData, B), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(true)
    expect(failures).toEqual([])
  })

  it('signs the account out at once while its process is starting, and shows no failure for the stop', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    await processes.ensure(A)
    await processes.stop(A)
    deps.env = { ...deps.env, FAKE_REPORT_MS: '300' }
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(createAccountProcesses(deps), () => signedIn, (_account, error) => failures.push(error))
    const starting = host.accountChanged()
    signedIn = null
    await host.accountChanged()
    await starting
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
    expect(failures).toEqual([])
  })

  it('lets a sign-out that fails hold up no later change', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    deps.env = { ...deps.env, FAKE_EXIT: '1' }
    const failures: unknown[] = []
    let signedIn: string | null = A
    const following = createAccountProcesses(deps)
    const host = createAccountProcessHost(following, () => signedIn, (_account, error) => failures.push(error))
    await host.accountChanged()
    signedIn = null
    await host.accountChanged()
    expect(failures.map(String)).toEqual([expect.stringContaining('exited before it served'), expect.stringContaining('was not signed out')])
    deps.env = { ...deps.env, FAKE_EXIT: '' }
    signedIn = B
    await host.accountChanged()
    expect(following.running()).toEqual([B])
    expect(failures).toHaveLength(2)
    await following.stopAll()
  })

  it('gives the window the device its account process reported, and none once it signed out', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    let signedIn: string | null = A
    const failures: unknown[] = []
    const host = createAccountProcessHost(processes, () => signedIn, (_account, error) => failures.push(error))
    expect(await host.deviceId()).toBeNull()
    const changing = host.accountChanged()
    await expect(host.deviceId()).resolves.toBe(`device-of-${A}`)
    await changing
    await expect(host.deviceId(A)).resolves.toBe(`device-of-${A}`)
    await expect(host.deviceId(B)).resolves.toBeNull()
    signedIn = null
    await host.accountChanged()
    await expect(host.deviceId()).resolves.toBeNull()
    expect(failures).toEqual([])
  })

  // Dot: a read for A still waiting on A's process must not answer A's device once the sign-in moved on (also back to A).
  it('answers no device for a read made before the sign-in changed, even back to the same account', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    await processes.ensure(A)
    await processes.ensure(B)
    await processes.stopAll()
    deps.env = { ...deps.env, FAKE_REPORT_MS: '300' }
    const following = createAccountProcesses(deps)
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(following, () => signedIn, (_account, error) => failures.push(error))
    const changes = [host.accountChanged()]
    const toB = host.deviceId()
    signedIn = B
    changes.push(host.accountChanged())
    await expect(toB).resolves.toBeNull()
    const backToA = host.deviceId()
    for (const next of [A, null, A]) {
      signedIn = next
      changes.push(host.accountChanged())
    }
    await expect(backToA).resolves.toBeNull()
    await expect(host.deviceId()).resolves.toBe(`device-of-${A}`)
    await Promise.all(changes)
    expect(failures).toEqual([])
    await following.stopAll()
  })

  // Dot: choosing an account again while its process is stopping reads the process that starts next, never the leaving one.
  it('reads the restarted process, not the stopping one, right after the account is chosen again', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(processes, () => signedIn, (_account, error) => failures.push(error))
    deps.env = { ...deps.env, FAKE_DEVICE_TAG: '-old' }
    await host.accountChanged()
    await expect(host.deviceId()).resolves.toBe(`device-of-${A}-old`)
    deps.env = { ...deps.env, FAKE_DEVICE_TAG: '-new' }
    signedIn = null
    const signingOut = host.accountChanged()
    signedIn = A
    const back = host.accountChanged()
    await expect(host.deviceId()).resolves.toBe(`device-of-${A}-new`)
    await Promise.all([signingOut, back])
    expect(processes.running()).toEqual([A])
    expect(failures).toEqual([])
  })

  it('signs out the restarted process when the account leaves again before it came up', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(processes, () => signedIn, (_account, error) => failures.push(error))
    await host.accountChanged()
    const changes: Promise<void>[] = []
    for (const next of [null, A, null]) {
      signedIn = next
      changes.push(host.accountChanged())
    }
    await Promise.all(changes)
    expect(failures).toEqual([])
    expect(processes.running()).toEqual([])
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
  })

  // Dot (P1-a): A, out, A, out, A, all before A's first process has stopped: the last sign-in gets a process of its own.
  it('gives the last sign-in its own process when sign-ins and sign-outs queue up behind a stopping one', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    deps.env = { ...deps.env, FAKE_STOP_MS: '300' }
    const slow = createAccountProcesses(deps)
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(slow, () => signedIn, (_account, error) => failures.push(error))
    await host.accountChanged()
    const changes: Promise<void>[] = []
    for (const next of [null, A, null, A]) {
      signedIn = next
      changes.push(host.accountChanged())
    }
    await expect(host.deviceId()).resolves.toBe(`device-of-${A}`)
    await Promise.all(changes)
    expect(slow.running()).toEqual([A])
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(true)
    expect(failures).toEqual([])
    await slow.stopAll()
  })

  // Without a keychain the account does not run, and the person is told why on the window, not only in the log.
  it('shows on the window why an account cannot run', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {}, dialog: {} }))
    const { createAccountProcessHost, showAccountProcessFailure } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    deps.seal = { ...deps.seal, available: () => false }
    const failures: unknown[] = []
    await createAccountProcessHost(createAccountProcesses(deps), () => A, (_account, error) => failures.push(error)).accountChanged()
    expect(failures).toHaveLength(1)
    const shown: object[] = []
    const window = { isDestroyed: () => false }
    const copy = hostCatalog('en-US').accountProcess
    const dialog = { showMessageBox: async (_win: unknown, options: object) => { shown.push(options); return { response: 0, checkboxChecked: false } } }
    showAccountProcessFailure(failures[0], { window: () => window as never, copy: () => copy, dialog: dialog as never })
    showAccountProcessFailure(new Error('no report within 60000 ms'), { window: () => window as never, copy: () => copy, dialog: dialog as never })
    expect(shown).toEqual([
      { type: 'error', message: copy.title, detail: copy.keychainUnavailable },
      { type: 'error', message: copy.title, detail: 'no report within 60000 ms' },
    ])
  })
})
