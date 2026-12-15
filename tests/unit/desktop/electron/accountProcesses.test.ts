import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import { accountDirectory, createAccountProcesses, type AccountProcessesDeps } from '../../../../apps/desktop/electron/account-process/account-processes'

// A stand-in for the server entry's `desktop-account` command, speaking its protocol: the first stdin line; `needs-grant`
// on file descriptor 3 when no sign-in is stored and the grant as the next line (a sign-out in its place: nothing signed
// in, exit); then `ready` (or `failed`, FAKE_FAIL), after FAKE_REPORT_MS. Commands wait until it has reported (as
// desktop-account-control.ts holds a sign-out); a sign-out removes the stored sign-in and writes the mark; the end of
// stdin stops it (143).
const FAKE_SERVER = `
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline')
let input = null, waitingGrant = false, reported = false, closed = false
const held = []
const session = () => path.join(input.directory, 'server-session.enc')
const run = (command) => {
  if (command.op === 'sign-out') { fs.rmSync(session(), { force: true }); fs.writeFileSync(path.join(input.directory, 'signed-out.json'), '{}') }
}
const serve = () => setTimeout(() => {
  fs.writeSync(3, JSON.stringify(process.env.FAKE_FAIL ? { event: 'failed', error: 'EADDRINUSE' } : { event: 'ready', socket: '/run/' + input.account + '.sock', deviceId: 'device-of-' + input.account + (process.env.FAKE_DEVICE_TAG || '') }) + '\\n')
  reported = true
  fs.appendFileSync(path.join(input.directory, 'events.log'), 'reported\\n')
  held.splice(0).forEach(run)
  if (closed) process.exit(143)
}, Number(process.env.FAKE_REPORT_MS || 0))
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!input) {
    input = JSON.parse(line)
    fs.mkdirSync(input.directory, { recursive: true })
    fs.writeFileSync(path.join(input.directory, 'first-line.json'), line)
    fs.writeFileSync(path.join(input.directory, 'launch.json'), JSON.stringify({ argv: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE, home: process.env.GUGU_SERVER_HOME }))
    if (process.env.FAKE_EXIT) process.exit(3)
    if (fs.existsSync(session())) return serve()
    waitingGrant = true
    return fs.writeSync(3, JSON.stringify({ event: 'needs-grant' }) + '\\n')
  }
  const command = JSON.parse(line)
  if (command.op === 'sign-out') fs.appendFileSync(path.join(input.directory, 'events.log'), 'sign-out received\\n')
  if (waitingGrant) {
    waitingGrant = false
    if (command.op === 'sign-out') { run(command); process.exit(0) }
    if (command.op !== 'grant') process.exit(4)
    fs.writeFileSync(session(), command.grant)
    return serve()
  }
  if (reported) run(command)
  else held.push(command)
}).on('close', () => {
  // Lines are taken in order: commands before the end still wait for the report (the end then stops it).
  closed = true
  if (reported || !input || waitingGrant || !held.length) { held.splice(0).forEach(run); process.exit(143) }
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
    env: { ...process.env, FAKE_EXIT: '', FAKE_FAIL: '', FAKE_REPORT_MS: '', FAKE_DEVICE_TAG: '' },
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

  it('signs out in the account process, which then stops; the window never touches the stored sign-in', async () => {
    await processes.ensure(A)
    const session = path.join(accountDirectory(deps.userData, A), 'server-session.enc')
    expect(existsSync(session)).toBe(true)
    await processes.signOut(A)
    expect(existsSync(session)).toBe(false)
    expect(processes.running()).toEqual([])
    expect(existsSync(accountDirectory(deps.userData, A))).toBe(true)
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

  // Dot's repro: a sign-out asked for while the process had not said whether it serves, and then it cannot serve.
  it('delivers a sign-out asked for before the process reports, also when it then cannot serve', async () => {
    await processes.ensure(A)
    await processes.stop(A)
    const session = path.join(accountDirectory(deps.userData, A), 'server-session.enc')
    expect(existsSync(session)).toBe(true)
    deps.env = { ...deps.env, FAKE_FAIL: '1', FAKE_REPORT_MS: '300' }
    const again = createAccountProcesses(deps)
    const starting = again.ensure(A)
    const signedOut = again.signOut(A)
    await expect(starting).rejects.toThrow('cannot serve: EADDRINUSE')
    await expect(signedOut).resolves.toBeUndefined()
    expect(existsSync(session)).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
    expect(again.running()).toEqual([])
  })

  it('says so when a sign-out cannot reach the account process, and still reaches one that cannot serve', async () => {
    await expect(processes.signOut(A)).rejects.toThrow('was not signed out')
    deps.env = { ...deps.env, FAKE_EXIT: '1' }
    const gone = createAccountProcesses(deps)
    await expect(gone.ensure(A)).rejects.toThrow('exited before it served')
    await expect(gone.signOut(A)).rejects.toThrow('was not signed out')
    deps.env = { ...deps.env, FAKE_EXIT: '' }
    await processes.ensure(B)
    await processes.stop(B)
    deps.env = { ...deps.env, FAKE_FAIL: '1' }
    const failing = createAccountProcesses(deps)
    await expect(failing.ensure(B)).rejects.toThrow('cannot serve')
    expect(failing.running()).toEqual([B])
    await expect(failing.signOut(B)).resolves.toBeUndefined()
    expect(existsSync(path.join(accountDirectory(deps.userData, B), 'server-session.enc'))).toBe(false)
    expect(failing.running()).toEqual([])
  })

  it('sends no grant once the account signed out while the window was getting it', async () => {
    const minted = Promise.withResolvers<{ deviceCode: string }>()
    deps.mintGrant = () => minted.promise
    const signing = createAccountProcesses(deps)
    const starting = signing.ensure(A)
    await vi.waitFor(() => expect(existsSync(path.join(accountDirectory(deps.userData, A), 'first-line.json'))).toBe(true))
    const signedOut = signing.signOut(A)
    minted.resolve({ deviceCode: 'grant-late' })
    await expect(signedOut).resolves.toBeUndefined()
    await expect(starting).rejects.toThrow('exited before it served')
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

  // Dot's repro through the window: A starts and then cannot serve; the person signs out meanwhile.
  it('signs the account out at once, also while its process is starting and then cannot serve', async () => {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
    const { createAccountProcessHost } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    await processes.ensure(A)
    await processes.stop(A)
    rmSync(path.join(accountDirectory(deps.userData, A), 'events.log'))
    deps.env = { ...deps.env, FAKE_FAIL: '1', FAKE_REPORT_MS: '300' }
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(createAccountProcesses(deps), () => signedIn, (_account, error) => failures.push(error))
    const starting = host.accountChanged()
    signedIn = null
    await host.accountChanged()
    await starting
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'server-session.enc'))).toBe(false)
    expect(existsSync(path.join(accountDirectory(deps.userData, A), 'signed-out.json'))).toBe(true)
    expect(failures.map(String)).toEqual([expect.stringContaining('cannot serve: EADDRINUSE')])
    // The sign-out went out when the person signed out, not behind the start's outcome.
    expect(readFileSync(path.join(accountDirectory(deps.userData, A), 'events.log'), 'utf8').trim().split('\n'))
      .toEqual(['sign-out received', 'reported'])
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
