import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import { accountDirectory, createAccountProcesses, type AccountProcessesDeps } from '../../../../apps/desktop/electron/account-process/account-processes'

// A stand-in for the server entry's `desktop-account` command, speaking its protocol: the first stdin line; `needs-grant`
// on file descriptor 3 when no sign-in is stored and the grant as the next line; then `ready` (or `failed`); a sign-out
// removes the stored sign-in; the end of stdin stops it (143).
const FAKE_SERVER = `
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline')
let input = null, waitingGrant = false
const serve = () => fs.writeSync(3, JSON.stringify(process.env.FAKE_FAIL ? { event: 'failed', error: 'EADDRINUSE' } : { event: 'ready', socket: '/run/' + input.account + '.sock' }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!input) {
    input = JSON.parse(line)
    fs.mkdirSync(input.directory, { recursive: true })
    fs.writeFileSync(path.join(input.directory, 'first-line.json'), line)
    fs.writeFileSync(path.join(input.directory, 'launch.json'), JSON.stringify({ argv: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE, home: process.env.GUGU_SERVER_HOME }))
    if (process.env.FAKE_EXIT) process.exit(3)
    if (fs.existsSync(path.join(input.directory, 'server-session.enc'))) return serve()
    waitingGrant = true
    return fs.writeSync(3, JSON.stringify({ event: 'needs-grant' }) + '\\n')
  }
  const command = JSON.parse(line)
  if (waitingGrant) {
    waitingGrant = false
    if (command.op !== 'grant') process.exit(4)
    fs.writeFileSync(path.join(input.directory, 'server-session.enc'), command.grant)
    return serve()
  }
  if (command.op === 'sign-out') fs.rmSync(path.join(input.directory, 'server-session.enc'), { force: true })
}).on('close', () => process.exit(143))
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
    env: { ...process.env, FAKE_EXIT: '', FAKE_FAIL: '' },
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
    const host = createAccountProcessHost(processes, () => signedIn, () => { throw new Error('nothing fails here') })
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
