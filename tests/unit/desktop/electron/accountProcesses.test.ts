import type { SpawnOptions } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import {
  ACCOUNT_STOP_TIMEOUT_MS,
  AccountProcessStoppedError,
  accountDirectory,
  createAccountProcesses,
  type AccountProcessesDeps,
} from '../../../../apps/desktop/electron/account-process/account-processes'
import { spawn as coreSpawn } from '@gugu/core/local/childProcess'
import type { MintGrant } from '../../../../apps/desktop/electron/server/ssh-install/runner'
import { DEFAULT_RUNTIME_STOP_TIMEOUT_MS } from '../../../../apps/desktop/electron/runtime-quit'

// A stand-in for the server entry's `desktop-account` command, speaking its protocol: the first stdin line. An account
// process holds the account's lock (fake.lock, its pid) from its first line, before any grant, while it runs; reports `needs-grant` on file descriptor 3 when no
// sign-in is stored and takes the grant as the next line; then `ready` (or `failed`, FAKE_FAIL), FAKE_REPORT_MS later,
// and `device` (its own pid in the id: each process is told apart) FAKE_DEVICE_MS after that, and exits by itself
// FAKE_CRASH_MS after that if set. With FAKE_KEYS it asks the window's keys once: as it serves (1), or as its stdin ends (leaving); answers go to keys.log. Of the commands it takes `appearance` (appended to appearances.log); the end of stdin stops it (143), FAKE_STOP_MS later, or never
// (FAKE_IGNORE_EOF: it is killed). Every start appends to starts.log. FAKE_RAW_REPORT is reported in place of `ready`.
// A sign-out process (`signOut: true`) writes sign-out-started, and FAKE_SIGNOUT_DELAY_MS later (a slow start) does its
// work whether or not its stdin is still open — unless the account's lock is held by a live process (9): if the
// window's record is still there with its generation, removes the stored sign-in and its renewal slot and writes the
// mark; exits 0 (FAKE_SIGNOUT_CODE before removing anything, 7 the first time with FAKE_SIGNOUT_FAIL_ONCE, never with
// FAKE_SIGNOUT_HANG).
const FAKE_SERVER = `
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline')
let input = null, waitingGrant = false
const session = () => path.join(input.directory, 'server-session.enc')
const lockFile = () => path.join(input.directory, 'fake.lock')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const askKeys = () => fs.writeSync(3, JSON.stringify({ event: 'keys', id: 'k1', method: 'open', value: 'sealed-of-' + input.account }) + '\\n')
const serve = () => setTimeout(() => {
  if (process.env.FAKE_FAIL) return fs.writeSync(3, JSON.stringify({ event: 'failed', error: 'EADDRINUSE' }) + '\\n')
  if (process.env.FAKE_RAW_REPORT) return fs.writeSync(3, process.env.FAKE_RAW_REPORT + '\\n')
  fs.writeSync(3, JSON.stringify({ event: 'ready', socket: '/run/' + input.account + '.sock' }) + '\\n')
  if (process.env.FAKE_KEYS === '1') askKeys()
  // As a fatal error: the summary is written, and the process exits at once.
  if (process.env.FAKE_FATAL_SUMMARY) {
    fs.writeSync(3, JSON.stringify({ event: 'error-summary', summary: { type: 'TypeError' } }) + '\\n')
    process.exit(1)
  }
  setTimeout(() => fs.writeSync(3, JSON.stringify({ event: 'device', deviceId: 'device-of-' + input.account + '-' + process.pid }) + '\\n'), Number(process.env.FAKE_DEVICE_MS || 0))
  if (process.env.FAKE_CRASH_MS) setTimeout(() => process.exit(5), Number(process.env.FAKE_CRASH_MS))
}, Number(process.env.FAKE_REPORT_MS || 0))
const signOut = (line) => {
  if (process.env.FAKE_SIGNOUT_HANG) return setInterval(() => undefined, 1000)
  if (process.env.FAKE_SIGNOUT_FAIL_ONCE && !fs.existsSync(path.join(input.directory, 'sign-out-failed-once'))) {
    fs.writeFileSync(path.join(input.directory, 'sign-out-failed-once'), '')
    process.exit(7)
  }
  fs.writeFileSync(path.join(input.directory, 'sign-out-line.json'), line)
  if (process.env.FAKE_SIGNOUT_CODE) process.exit(Number(process.env.FAKE_SIGNOUT_CODE))
  if (fs.existsSync(lockFile()) && alive(Number(fs.readFileSync(lockFile(), 'utf8')))) process.exit(9)
  const record = path.join(path.dirname(path.dirname(input.directory)), 'account-sign-outs', input.account)
  if (!fs.existsSync(record) || fs.readFileSync(record, 'utf8') !== input.generation) process.exit(0)
  fs.rmSync(session() + '.next', { force: true })
  fs.rmSync(session(), { force: true })
  fs.writeFileSync(path.join(input.directory, 'signed-out.json'), '{}')
  process.exit(0)
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!input) {
    input = JSON.parse(line)
    fs.mkdirSync(input.directory, { recursive: true })
    if (process.env.FAKE_EXIT) process.exit(3)
    if (input.signOut) {
      fs.writeFileSync(path.join(input.directory, 'sign-out-started'), String(process.pid))
      return setTimeout(() => signOut(line), Number(process.env.FAKE_SIGNOUT_DELAY_MS || 0))
    }
    fs.writeFileSync(lockFile(), String(process.pid))
    process.on('exit', () => { if (fs.readFileSync(lockFile(), 'utf8') === String(process.pid)) fs.rmSync(lockFile()) })
    fs.appendFileSync(path.join(input.directory, 'starts.log'), process.pid + '\\n')
    fs.writeFileSync(path.join(input.directory, 'first-line.json'), line)
    fs.writeFileSync(path.join(input.directory, 'launch.json'), JSON.stringify({ argv: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE, home: process.env.GUGU_SERVER_HOME, machineHome: process.env.GUGU_MACHINE_HOME, app: [process.env.GUGU_TASK_HOST_APP_PATH, process.env.GUGU_TASK_HOST_VERSION, process.env.GUGU_TASK_HOST_PACKAGED], held: process.env.GUGU_ACCOUNT_HELD }))
    if (fs.existsSync(session())) return serve()
    waitingGrant = true
    return fs.writeSync(3, JSON.stringify({ event: 'needs-grant' }) + '\\n')
  }
  const command = JSON.parse(line)
  if (input.signOut) process.exit(4)
  if (command.op === 'voice-call' || command.op === 'device-slept' || command.op === 'host-resumed') {
    fs.appendFileSync(path.join(input.directory, 'told.log'), line + '\\n')
    return fs.writeSync(3, JSON.stringify({ event: command.op, id: command.id, ...(command.op === 'voice-call' ? { delivered: command.sessionId === 'replaced' ? 'replaced' : command.sessionId === 'session-a' } : {}) }) + '\\n')
  }
  if (command.op === 'busy-sessions' || command.op === 'stop-terminals') {
    fs.appendFileSync(path.join(input.directory, 'told.log'), line + '\\n')
    const file = path.join(input.directory, command.op + '.json')
    return fs.writeSync(3, JSON.stringify({ event: command.op, id: command.id, ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { sessions: [], running: null }) }) + '\\n')
  }
  if (command.op === 'keys') return fs.appendFileSync(path.join(input.directory, 'keys.log'), line + '\\n')
  if (command.op === 'appearance') return fs.appendFileSync(path.join(input.directory, 'appearances.log'), JSON.stringify(command.appearance) + '\\n')
  if (!waitingGrant || command.op !== 'grant') process.exit(4)
  waitingGrant = false
  fs.writeFileSync(session(), command.grant)
  serve()
}).on('close', () => {
  if (input && input.signOut) return
  if (process.env.FAKE_KEYS === 'leaving') { askKeys(); fs.writeFileSync(path.join(input.directory, 'asked-leaving'), '') }
  if (process.env.FAKE_IGNORE_EOF) return setInterval(() => undefined, 1000)
  setTimeout(() => process.exit(143), Number(process.env.FAKE_STOP_MS || 0))
})
`

const A = 'acct-a'
const B = 'acct-b'

let root: string
let deps: AccountProcessesDeps
let mints: number
let made: [string, boolean][]
let mint: MintGrant
let processes: ReturnType<typeof createAccountProcesses>

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'acct-'))
  const dist = path.join(root, 'dist')
  mkdirSync(dist)
  writeFileSync(path.join(dist, 'server-boot.cjs'), '')
  writeFileSync(path.join(dist, 'server.js'), FAKE_SERVER)
  mints = 0
  made = []
  mint = async () => { mints += 1; return { deviceCode: `grant-${mints}` } }
  deps = {
    userData: path.join(root, 'userData'),
    distDir: dist,
    execPath: process.execPath,
    app: { path: '/opt/Gugu/resources/app.asar', version: '9.8.7', packaged: true },
    log: { info: () => undefined, error: () => undefined },
    appearance: () => ({ locale: 'zh-CN', dark: false }),
    keys: async () => { throw new Error('nothing asks here') },
    makeDirectory: (id) => { made.push([id, existsSync(path.join(root, 'userData', 'accounts', id))]) },
    env: { ...process.env, FAKE_EXIT: '', FAKE_FAIL: '', FAKE_REPORT_MS: '', FAKE_DEVICE_MS: '', FAKE_STOP_MS: '', FAKE_IGNORE_EOF: '', FAKE_SIGNOUT_CODE: '', FAKE_SIGNOUT_HANG: '', FAKE_SIGNOUT_FAIL_ONCE: '', FAKE_CRASH_MS: '', FAKE_SIGNOUT_DELAY_MS: '', FAKE_RAW_REPORT: '', FAKE_KEYS: '', FAKE_FATAL_SUMMARY: '' },
    readyTimeoutMs: 10_000,
  }
  processes = createAccountProcesses(deps)
})

afterEach(async () => {
  await processes.stopAll()
  rmSync(root, { recursive: true, force: true })
})

const dir = (account: string) => accountDirectory(deps.userData, account)
const firstLine = (account: string) => JSON.parse(readFileSync(path.join(dir(account), 'first-line.json'), 'utf8'))
const starts = (account: string) => existsSync(path.join(dir(account), 'starts.log'))
  ? readFileSync(path.join(dir(account), 'starts.log'), 'utf8').trim().split('\n') : []
const session = (account: string) => path.join(dir(account), 'server-session.enc')
const signedOutRecord = (account: string) => path.join(deps.userData, 'account-sign-outs', account)

describe('account processes', () => {
  it('starts the account in its own directory, grants it when it asks, and is ready when it reports so', async () => {
    deps.env = { ...deps.env, GUGU_HOME: '/window/home', GUGU_MACHINE_HOME: '/inherited' }
    const running = await processes.ensure(A, mint)
    expect(running.socket).toBe(`/run/${A}.sock`)
    // No key is handed over: the process keeps its own beside its credentials (electron-shim.ts @@@host-secret-key).
    expect(firstLine(A)).toEqual({ account: A, directory: path.join(deps.userData, 'accounts', A), appearance: { locale: 'zh-CN', dark: false } })
    expect(readFileSync(session(A), 'utf8')).toBe('grant-1')
    expect(existsSync(path.join(deps.userData, 'account-keys'))).toBe(false)
    const launch = JSON.parse(readFileSync(path.join(dir(A), 'launch.json'), 'utf8'))
    expect(launch).toMatchObject({ argv: ['desktop-account'], runAsNode: '1', home: path.join(deps.userData, 'account-processes'), machineHome: '/window/home', app: ['/opt/Gugu/resources/app.asar', '9.8.7', '1'] })
  })

  it('reuses a running process, and restarts a stopped one with no new grant', async () => {
    const first = await processes.ensure(A, mint)
    expect((await processes.ensure(A, mint)).pid).toBe(first.pid)
    await processes.stop(A)
    expect(processes.running()).toEqual([])
    const again = await processes.ensure(A, mint)
    expect(again.pid).not.toBe(first.pid)
    expect(firstLine(A)).toEqual({ account: A, directory: path.join(deps.userData, 'accounts', A), appearance: { locale: 'zh-CN', dark: false } })
    expect(mints).toBe(1)
  })

  // Only the window knows its language and tone: the running account is told of a change; a later start reads it in its first line.
  it('tells the running account what the window is drawn in, and a later start in its first line', async () => {
    let appearance: ReturnType<AccountProcessesDeps['appearance']> = { locale: 'zh-CN', dark: false }
    const toldAppearances = () => existsSync(path.join(dir(A), 'appearances.log')) ? readFileSync(path.join(dir(A), 'appearances.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    const processes = createAccountProcesses({ ...deps, appearance: () => appearance })
    try {
      await processes.ensure(A, mint)
      appearance = { locale: 'en-US', dark: true }
      processes.appearanceChanged(A)
      await vi.waitFor(() => expect(toldAppearances()).toEqual([appearance]))
      await processes.stop(A)
      processes.appearanceChanged(A)
      await processes.ensure(A, mint)
      expect(firstLine(A).appearance).toEqual(appearance)
      expect(toldAppearances(), 'a stopped one is told nothing').toHaveLength(1)
    } finally {
      await processes.stopAll()
    }
  })

  it('reports the device apart from serving, from the process that registered it, and never makes a read wait', async () => {
    const reported: string[] = []
    deps.env = { ...deps.env, FAKE_DEVICE_MS: '300' }
    const later = createAccountProcesses({ ...deps, deviceReported: (account) => reported.push(account) })
    const running = await later.ensure(A, mint)
    expect(later.device(A)).toBeNull()
    await vi.waitFor(() => expect(reported).toEqual([A]))
    expect(later.device(A)).toBe(`device-of-${A}-${running.pid}`)
    await later.stop(A)
    expect(later.device(A)).toBeNull()
  })

  it('passes on the error summary of a process that ends right after writing it', async () => {
    const got: unknown[][] = []
    deps.env = { ...deps.env, FAKE_FATAL_SUMMARY: '1' }
    const failing = createAccountProcesses({ ...deps, errorSummary: (...args) => got.push(args) })
    await failing.ensure(A, mint).catch(() => undefined)
    await vi.waitFor(() => expect(got).toEqual([[A, { type: 'TypeError' }, undefined]]))
    await failing.stopAll()
  })

  it('signs out once its process has stopped, in a process of its own; the window never touches the stored sign-in', async () => {
    await processes.ensure(A, mint)
    writeFileSync(`${session(A)}.next`, 'renewed')
    await processes.signOut(A)
    expect(existsSync(session(A))).toBe(false)
    expect(existsSync(`${session(A)}.next`)).toBe(false)
    expect(processes.running()).toEqual([])
    expect(existsSync(dir(A))).toBe(true)
    const line = JSON.parse(readFileSync(path.join(dir(A), 'sign-out-line.json'), 'utf8'))
    expect(line).toEqual({ account: A, directory: path.join(deps.userData, 'accounts', A), signOut: true, generation: expect.stringMatching(/^[0-9a-f]{32}$/) })
  })

  // Review (P1-b): a process killed for outstaying its stop leaves its sign-in on disk; the sign-out still removes it.
  it('signs out a process that had to be killed', async () => {
    deps.env = { ...deps.env, FAKE_IGNORE_EOF: '1' }
    const stubborn = createAccountProcesses(deps)
    await stubborn.ensure(A, mint)
    // Only the wait for the stuck process is skipped: its sign-out is a new process, with the whole limit to come up.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const signedOut = stubborn.signOut(A)
    try {
      await vi.advanceTimersByTimeAsync(ACCOUNT_STOP_TIMEOUT_MS)
    } finally {
      vi.useRealTimers()
    }
    await signedOut
    expect(stubborn.running()).toEqual([])
    expect(existsSync(session(A))).toBe(false)
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
  })

  it('says the account was not signed out when its sign-out process fails', async () => {
    await processes.ensure(A, mint)
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '7' }
    await expect(processes.signOut(A)).rejects.toThrow('was not signed out: its sign-out exited with 7')
    expect(processes.running()).toEqual([])
  })

  it('fails loudly when the process exits before it serves, or reports that it cannot', async () => {
    deps.env = { ...deps.env, FAKE_EXIT: '1' }
    await expect(createAccountProcesses(deps).ensure(A, mint)).rejects.toThrow('exited before it served')
    deps.env = { ...deps.env, FAKE_EXIT: '', FAKE_FAIL: '1' }
    await expect(createAccountProcesses(deps).ensure(B, mint)).rejects.toThrow('cannot serve: EADDRINUSE')
  })

  // The window hears the computer's power events and holds the voice call; the sessions are in the accounts' processes.
  const told = (account: string) => existsSync(path.join(dir(account), 'told.log'))
    ? readFileSync(path.join(dir(account), 'told.log'), 'utf8').trim().split('\n').map(line => ({ ...JSON.parse(line), id: undefined })) : []

  it('tells a voice call to the account\'s process, and answers what the session said', async () => {
    await processes.ensure(A, mint)
    await expect(processes.announceVoiceCall(A, { sessionId: 'session-a', active: true, callId: 'call-1' })).resolves.toBe(true)
    await expect(processes.announceVoiceCall(A, { sessionId: 'elsewhere', active: true, callId: 'call-2' })).resolves.toBe(false)
    expect(told(A)[0]).toEqual({ op: 'voice-call', sessionId: 'session-a', active: true, callId: 'call-1' })
    await processes.stop(A)
    await expect(processes.announceVoiceCall(A, { sessionId: 'session-a', active: false, callId: 'call-1' })).rejects.toThrow('No process of acct-a runs')
  })

  it('tells the account\'s process of the computer\'s sleep and wake, one still coming up too', async () => {
    void processes.ensure(A, mint)
    await vi.waitFor(() => expect(starts(A)).toHaveLength(1))
    processes.deviceSlept(A, { since: 1_000, until: 61_000, source: 'native-power' })
    processes.hostResumed(A)
    await vi.waitFor(() => expect(told(A)).toEqual([{ op: 'device-slept', since: 1_000, until: 61_000, source: 'native-power' }, { op: 'host-resumed' }]))
  })

  // Cold review of #6082: a report is never logged as it came, since it can carry a secret.
  it('names no part of a report it cannot take, a malformed answer or a torn line', async () => {
    const accessToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret-part'
    deps.env = { ...deps.env, FAKE_RAW_REPORT: JSON.stringify({ event: 'voice-call', id: 7, accessToken, refreshToken: 'refresh-secret' }) }
    const malformed = await createAccountProcesses(deps).ensure(A, mint).then(() => null, (error: Error) => error.message)
    expect(malformed).toContain('voice-call for no request')
    deps.env = { ...deps.env, FAKE_RAW_REPORT: JSON.stringify({ event: 'voice-call', accessToken }).slice(0, -5) }
    const torn = await createAccountProcesses(deps).ensure(B, mint).then(() => null, (error: Error) => error.message)
    expect(torn).toContain('unreadable report')
    for (const message of [malformed, torn]) expect(message).not.toContain('eyJ')
  })

  // Review (P1-3): a child that cannot be spawned emits `error` and no `exit`; both kinds still end, nothing waits forever.
  it('ends a process that could not be started, for a start and for a sign-out alike', async () => {
    deps.execPath = path.join(root, 'no-such-executable')
    const missing = createAccountProcesses(deps)
    await expect(missing.ensure(A, mint)).rejects.toThrow('could not be started')
    expect(missing.running()).toEqual([])
    await expect(missing.signOut(A)).rejects.toThrow('sign-out could not be started')
    // Nothing of the failed start is held: a later run starts again (and fails again, as the executable is still missing).
    await expect(missing.ensure(A, mint)).rejects.toThrow('could not be started')
  })

  // Review (round 2, P1-3): a run that does not come up (here still waiting for its grant) is over: its process is
  // stopped at once, it has no device, and nothing waits on it.
  it('ends a run whose grant the window cannot get', async () => {
    await expect(processes.ensure(A, async () => ({ error: 'notSignedIn' }))).rejects.toThrow('no sign-in grant: notSignedIn')
    expect(processes.device(A)).toBeNull()
    await vi.waitFor(() => expect(processes.running()).toEqual([]))
  })

  it('stops a process still starting for a sign-out, which then clears the sign-in; the stop is no start failure', async () => {
    await processes.ensure(A, mint)
    await processes.stop(A)
    deps.env = { ...deps.env, FAKE_FAIL: '1', FAKE_REPORT_MS: '300' }
    const again = createAccountProcesses(deps)
    const starting = again.ensure(A, mint)
    const signedOut = again.signOut(A)
    await expect(starting).rejects.toBeInstanceOf(AccountProcessStoppedError)
    await expect(signedOut).resolves.toBeUndefined()
    expect(existsSync(session(A))).toBe(false)
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
    expect(again.running()).toEqual([])
  })

  // Review (P2): a stop ends the start at once; a ready reported after it does not bring the old process back.
  it('ends a start the moment it is stopped, and answers it no more', async () => {
    deps.env = { ...deps.env, FAKE_REPORT_MS: '400', FAKE_STOP_MS: '600' }
    const slow = createAccountProcesses(deps)
    const starting = slow.ensure(A, mint)
    await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'first-line.json'))).toBe(true))
    const t0 = Date.now()
    const stopping = slow.stop(A)
    await expect(starting).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(Date.now() - t0).toBeLessThan(300)
    expect(slow.ready(A)).toBeNull()
    expect(slow.device(A)).toBeNull()
    await stopping
  })

  it('signs out an account with no process, and one whose process cannot serve', async () => {
    await processes.ensure(B, mint)
    await processes.stop(B)
    await expect(processes.signOut(B)).resolves.toBeUndefined()
    expect(existsSync(session(B))).toBe(false)
    deps.env = { ...deps.env, FAKE_FAIL: '1' }
    const failing = createAccountProcesses(deps)
    await expect(failing.ensure(A, mint)).rejects.toThrow('cannot serve')
    // One that cannot serve is not left running.
    await vi.waitFor(() => expect(failing.running()).toEqual([]))
    await expect(failing.signOut(A)).resolves.toBeUndefined()
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
    expect(failing.running()).toEqual([])
  })

  it('sends no grant, and leaves no sign-in, when the account signs out while the window is getting its grant', async () => {
    const minted = Promise.withResolvers<{ deviceCode: string }>()
    const starting = processes.ensure(A, () => minted.promise)
    await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'first-line.json'))).toBe(true))
    const signedOut = processes.signOut(A)
    minted.resolve({ deviceCode: 'grant-late' })
    await expect(signedOut).resolves.toBeUndefined()
    await expect(starting).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(existsSync(session(A))).toBe(false)
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
  })

  // Review (P2): a run that never started (its directory not made) leaves nothing that answers a later run with its old error.
  it('refuses while its directory cannot be made, and starts once it can', async () => {
    let made = false
    const guarded = createAccountProcesses({ ...deps, makeDirectory: () => { if (!made) throw new Error('the directory is not made') } })
    await expect(guarded.ensure(A, mint)).rejects.toThrow('the directory is not made')
    made = true
    await expect(guarded.ensure(A, mint)).resolves.toMatchObject({ socket: `/run/${A}.sock` })
    await guarded.stopAll()
  })

  // Review (P1-2/P2): a start asked while the account is still stopping, then stopped itself, never starts.
  it('never starts a run that a later stop cancelled while it waited', async () => {
    deps.env = { ...deps.env, FAKE_STOP_MS: '300' }
    const slow = createAccountProcesses(deps)
    await slow.ensure(A, mint)
    const stopping = slow.stop(A)
    const queued = slow.ensure(A, mint)
    const stoppedAgain = slow.stop(A)
    await expect(queued).rejects.toBeInstanceOf(AccountProcessStoppedError)
    await Promise.all([stopping, stoppedAgain])
    expect(starts(A)).toHaveLength(1)
    expect(slow.running()).toEqual([])
  })

  // Review (rounds 3, 4): quitting stops every process of every account — account processes and a sign-out under way —
  // each within the stop timeout from the quit (an earlier stop's wait notwithstanding), starts no sign-out and nothing
  // else after; a stopped sign-out is no failure and keeps its record for the next start.
  it('stops every process of every account within the stop timeout when quitting, sign-outs included, and starts nothing after', async () => {
    expect(ACCOUNT_STOP_TIMEOUT_MS).toBeLessThan(DEFAULT_RUNTIME_STOP_TIMEOUT_MS)
    deps.stopTimeoutMs = 600
    const stubborn = createAccountProcesses(deps)
    deps.env = { ...deps.env, FAKE_IGNORE_EOF: '1' }
    await stubborn.ensure(A, mint)
    deps.env = { ...deps.env, FAKE_IGNORE_EOF: '' }
    await stubborn.ensure(B, mint)
    // A signs out, its process not yet stopped when the quit comes: its sign-out never starts.
    const stopping = stubborn.signOut(A)
    stopping.catch(() => undefined)
    deps.env = { ...deps.env, FAKE_SIGNOUT_HANG: '1' }
    const signingOut = stubborn.signOut(B)
    signingOut.catch(() => undefined)
    await vi.waitFor(() => expect(existsSync(path.join(dir(B), 'sign-out-started'))).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 200))
    const t0 = Date.now()
    await stubborn.stopAll()
    expect(Date.now() - t0).toBeLessThan(600 + 200)
    expect(stubborn.running()).toEqual([])
    await expect(stopping).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(existsSync(path.join(dir(A), 'sign-out-started'))).toBe(false)
    expect(existsSync(signedOutRecord(A))).toBe(true)
    await expect(signingOut).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(existsSync(signedOutRecord(B))).toBe(true)
    // An account with nothing to finish does not start either.
    await expect(stubborn.ensure('acct-c', mint)).rejects.toBeInstanceOf(AccountProcessStoppedError)
    expect(stubborn.running()).toEqual([])
  })

  // Review (round 6): a sign-out asked while an earlier one is under way records a new generation; the earlier one then
  // removes nothing, and the window keeps the later record for the later sign-out, which removes the sign-in.
  it('keeps a later sign-out\'s record when an earlier one finds it and removes nothing', async () => {
    deps.env = { ...deps.env, FAKE_SIGNOUT_DELAY_MS: '300' }
    const slow = createAccountProcesses(deps)
    await slow.ensure(A, mint)
    const first = slow.signOut(A)
    await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'sign-out-started'))).toBe(true))
    const second = slow.signOut(A)
    await Promise.all([first, second])
    expect(existsSync(session(A))).toBe(false)
    expect(existsSync(signedOutRecord(A))).toBe(false)
  })

  // Review (round 6): after the quit no run is live: a read of the account's process gets none, not the stopped one.
  it('answers no process for an account once the quit has stopped it', async () => {
    await processes.ensure(A, mint)
    await processes.stopAll()
    expect(processes.ready(A)).toBeNull()
    expect(processes.device(A)).toBeNull()
  })

  // Review (round 3): the sign-out is the window's own record, written the moment it is decided; the account's
  // directory is brought to agree with it after.
  it('records a sign-out at once, and drops the record once the sign-in is removed', async () => {
    await processes.ensure(A, mint)
    const signingOut = processes.signOut(A)
    expect(existsSync(signedOutRecord(A))).toBe(true)
    await signingOut
    expect(existsSync(signedOutRecord(A))).toBe(false)
    expect(existsSync(session(A))).toBe(false)
  })

  // Review (round 3): a sign-out cut short or failed is finished before the account runs again — by this window or the
  // next one on the same directory — and the account never runs on the sign-in it was signed out of.
  it('finishes an unfinished sign-out before the account runs again, also after a restart', async () => {
    await processes.ensure(A, mint)
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '7' }
    await expect(processes.signOut(A)).rejects.toThrow('was not signed out')
    await processes.stopAll()
    const next = createAccountProcesses(deps)
    await expect(next.ensure(A, mint)).rejects.toThrow('was not signed out: its sign-out exited with 7')
    expect(starts(A)).toHaveLength(1)
    expect(existsSync(session(A))).toBe(true)
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '' }
    await next.ensure(A, mint)
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
    expect(existsSync(signedOutRecord(A))).toBe(false)
    expect(readFileSync(session(A), 'utf8')).toBe('grant-2')
    expect(starts(A)).toHaveLength(2)
    await next.stopAll()
  })

  // Review (round 4): the window that began a sign-out really exits (no quit, no wait) while its sign-out process is still
  // starting; the next window finishes the sign-out, signs in again and stops (round 6: no lock left to refuse it), and
  // the old sign-out, let go only then, removes nothing of the new sign-in: under the lock, its record is gone.
  it('hands an unfinished sign-out to the next window when the one that began it exits, and the old one removes nothing new', async () => {
    const parent = path.join(root, 'parent.mts')
    writeFileSync(parent, `
      import { existsSync } from 'node:fs'
      import path from 'node:path'
      import { createAccountProcesses } from ${JSON.stringify(path.resolve('apps/desktop/electron/account-process/account-processes'))}
      const deps = JSON.parse(process.env.PARENT_DEPS!)
      const processes = createAccountProcesses({ ...deps, env: process.env, log: { info: () => undefined, error: () => undefined }, appearance: () => ({ locale: 'zh-CN', dark: false }), makeDirectory: () => undefined })
      await processes.ensure('${A}', async () => ({ deviceCode: 'grant-old' }))
      process.env.FAKE_SIGNOUT_DELAY_MS = '1500'
      void processes.signOut('${A}').catch(() => undefined)
      const started = path.join(deps.userData, 'accounts', '${A}', 'sign-out-started')
      while (!existsSync(started)) await new Promise((resolve) => setTimeout(resolve, 20))
      process.exit(0)
    `)
    const { spawnSync } = await import('node:child_process')
    const ran = spawnSync(path.resolve('node_modules/.bin/tsx'), ['--tsconfig', path.resolve('tsconfig.json'), parent], {
      env: { ...process.env, ...deps.env, PARENT_DEPS: JSON.stringify({ userData: deps.userData, distDir: deps.distDir, execPath: deps.execPath, app: deps.app }) },
      encoding: 'utf8', timeout: 30_000,
    })
    expect(ran.status, ran.stderr).toBe(0)
    expect(existsSync(signedOutRecord(A))).toBe(true)
    const next = createAccountProcesses(deps)
    await next.ensure(A, mint)
    expect(readFileSync(session(A), 'utf8')).toBe('grant-1')
    expect(next.running()).toEqual([A])
    await next.stopAll()
    // Long past the old sign-out's slow start.
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    expect(readFileSync(session(A), 'utf8')).toBe('grant-1')
  }, 30_000)

  // Review (round 4): the record is the sign-out's first step; one that cannot be written fails it before anything
  // happens, and one that cannot be read starts nothing (only its absence reads as "not signed out").
  it('fails a sign-out whose record cannot be written, and starts no run whose record cannot be read', async () => {
    await processes.ensure(A, mint)
    writeFileSync(path.join(deps.userData, 'account-sign-outs'), 'not a directory')
    expect(() => processes.signOut(A)).toThrow()
    expect(processes.running()).toEqual([A])
    await processes.stop(A)
    await expect(processes.ensure(A, mint)).rejects.toThrow(/ENOTDIR/)
    expect(starts(A)).toHaveLength(1)
  })

  // Review (round 3): A asked again while its sign-out fails: the run fails with it, it does not pass as started.
  it('fails a run asked while the account sign-out is failing', async () => {
    await processes.ensure(A, mint)
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '7' }
    const signingOut = processes.signOut(A)
    signingOut.catch(() => undefined)
    await expect(processes.ensure(A, mint)).rejects.toThrow('was not signed out')
    await expect(signingOut).rejects.toThrow('was not signed out')
    expect(starts(A)).toHaveLength(1)
    expect(processes.running()).toEqual([])
  })

  // Review (round 3): a process that ends by itself after serving is ended as any other run; the next run starts anew.
  it('ends the run of a process that exited by itself, and starts a new one for the next run', async () => {
    deps.env = { ...deps.env, FAKE_CRASH_MS: '100' }
    const crashing = createAccountProcesses(deps)
    const first = await crashing.ensure(A, mint)
    await vi.waitFor(() => expect(crashing.ready(A)).toBeNull())
    deps.env = { ...deps.env, FAKE_CRASH_MS: '' }
    const second = await crashing.ensure(A, mint)
    expect(second.pid).not.toBe(first.pid)
    await crashing.stopAll()
  })
})

describe('the window following its sign-in', () => {
  async function hostModule() {
    vi.doMock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {}, dialog: {} }))
    return import('../../../../apps/desktop/electron/account-process/account-process-host')
  }

  it('says what leaving the account would interrupt, a session on a call too, and the terminal that would not stop', async () => {
    const { createAccountProcessHost } = await hostModule()
    let signedIn: string | null = null
    const host = createAccountProcessHost(processes, () => signedIn, () => mint, () => undefined)
    await expect(host.busySessions()).resolves.toEqual([])
    await expect(host.stopTerminals()).resolves.toBeNull()
    signedIn = A
    await host.accountChanged()
    await expect(host.busySessions()).resolves.toEqual([])
    writeFileSync(path.join(dir(A), 'busy-sessions.json'), JSON.stringify({ sessions: ['session-a', 'other'] }))
    await host.announceVoiceCall('session-a', true, 'call-1')
    await host.announceVoiceCall('session-c', true, 'call-2')
    await expect(host.busySessions()).resolves.toEqual(['session-a', 'other', 'session-c'])
    await host.announceVoiceCall('session-c', false, 'call-2')
    await expect(host.busySessions()).resolves.toEqual(['session-a', 'other'])
    // A call another one replaced interrupts nothing, whether it is told so itself or the new one is taken first.
    await expect(host.announceVoiceCall('replaced', true, 'call-3')).resolves.toBe('replaced')
    await host.announceVoiceCall('session-c', true, 'call-4')
    await expect(host.busySessions()).resolves.toEqual(['session-a', 'other', 'session-c'])
    await expect(host.announceVoiceCall('session-a', true, 'call-5')).resolves.toBe(true)
    await expect(host.busySessions()).resolves.toEqual(['session-a', 'other'])
    writeFileSync(path.join(dir(A), 'stop-terminals.json'), JSON.stringify({ running: 'Deploy' }))
    await expect(host.stopTerminals()).resolves.toBe('Deploy')
    writeFileSync(path.join(dir(A), 'busy-sessions.json'), JSON.stringify({ error: 'no database' }))
    await expect(host.busySessions()).rejects.toThrow('no database')
  })

  // The window's session page reaches the signed-in account's process as a machine, by the device
  // it reported, over the attach socket it reported ready with. Nothing else is a home: not another account's process.
  // While it comes up the home is the account with no device yet, so the page's first requests wait for it (a new
  // account's first run asked before its process served, and was told there was no host).
  it('publishes the signed-in account\'s process as the home once it serves with its device, and moves it with the sign-in', async () => {
    const { createAccountProcessHost } = await hostModule()
    let signedIn: string | null = A
    const homes: unknown[] = []
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    const following = createAccountProcesses({ ...deps, deviceReported: () => host?.deviceReported() })
    host = createAccountProcessHost(following, () => signedIn, () => mint, () => undefined, (home) => homes.push(home))
    try {
      expect(host.home()).toBeNull()
      const starting = host.accountChanged()
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: false })
      await starting
      await vi.waitFor(() => expect(host!.home()?.deviceId).toMatch(/^device-of-acct-a-/))
      const homeA = host.home()!
      expect(host.localAccount(homeA.deviceId!)).toEqual({ accountId: A, socket: '/run/acct-a.sock' })
      expect(host.localAccount('device-of-someone-else')).toBeNull()

      // Switching straight to B (no leave: switching does not sign A out). At once on the change, before B's process
      // has answered: A's process is stopping and is no longer the window's home.
      signedIn = B
      const switching = host.accountChanged()
      expect(host.home()).toEqual({ accountId: B, deviceId: null, down: false })
      expect(host.localAccount(homeA.deviceId!)).toBeNull()
      await switching
      await vi.waitFor(() => expect(host!.home()?.deviceId).toMatch(/^device-of-acct-b-/))
      expect(host.localAccount(host.home()!.deviceId!)).toEqual({ accountId: B, socket: '/run/acct-b.sock' })
      expect(following.running()).toEqual([B])
      expect(homes).toEqual([{ accountId: A, deviceId: null, down: false }, homeA, { accountId: B, deviceId: null, down: false }, host.home()])

      // Signed out: no home, and nothing coming.
      signedIn = null
      await host.leave(null)
      expect(host.home()).toBeNull()
    } finally {
      await following.stopAll()
    }
  })

  it('runs one account\'s process at a time: the one before has ended when the next starts, signed in still, and the current one signs out when the window does', async () => {
    const { createAccountProcessHost } = await hostModule()
    let signedIn: string | null = A
    const failures: unknown[] = []
    const host = createAccountProcessHost(processes, () => signedIn, () => mint, (_account, error) => failures.push(error))
    await host.accountChanged()
    deps.env!.FAKE_STOP_MS = '150'
    signedIn = B
    await host.leave(B)
    const switching = host.accountChanged()
    expect(processes.running()).toEqual([A])
    await switching
    expect(processes.running()).toEqual([B])
    expect(existsSync(path.join(dir(A), 'instance.lock'))).toBe(false)
    // Away and back before the first stop is done: only the last account starts.
    signedIn = A
    const back = host.accountChanged()
    signedIn = B
    await Promise.all([back, host.accountChanged()])
    expect(processes.running()).toEqual([B])
    expect(starts(A)).toHaveLength(1)
    await host.leave(null)
    signedIn = null
    await host.accountChanged()
    await vi.waitFor(() => expect(existsSync(path.join(dir(B), 'signed-out.json'))).toBe(true))
    expect(existsSync(session(B))).toBe(false)
    // B's sign-out process is listed until it exits, a moment after its marker is written.
    await vi.waitFor(() => expect(processes.running()).toEqual([]))
    expect(existsSync(session(A))).toBe(true)
    expect(failures).toEqual([])
  })

  // Closing the account on screen (account-closure-host.ts): its process ends and stays ended, its sign-in kept, until the
  // closure is cancelled (it runs again) or done (it signs out). Another account is never touched by either.
  it('ends the account\'s process for a closure, runs it again when cancelled, and signs it out once closed', async () => {
    const { createAccountProcessHost } = await hostModule()
    let signedIn: string | null = A
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    // Its terminals are in a tmux server of the account's own: a stand-in for tmux records what is asked of it.
    const tmux = path.join(root, 'tmux'), asked = path.join(root, 'tmux.log')
    writeFileSync(tmux, `#!/bin/sh\necho "$@" >> '${asked}'\n`, { mode: 0o755 })
    const ended = () => readFileSync(asked, 'utf8').trim().split('\n')
    const following = createAccountProcesses({ ...deps, env: { ...deps.env, GUGU_TMUX_BIN: tmux }, deviceReported: () => host?.deviceReported() })
    host = createAccountProcessHost(following, () => signedIn, () => mint, () => undefined)
    try {
      await host.accountChanged()
      await vi.waitFor(() => expect(host!.home()?.deviceId).toBeTruthy())
      await host.stopAccount(A)
      expect(following.running()).toEqual([])
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: true })
      expect(ended()).toEqual([expect.stringMatching(/^-L \S+-acct-a kill-server$/)])
      await host.accountChanged()
      await host.stopAccount(A)
      expect(following.running()).toEqual([])
      expect(existsSync(session(A))).toBe(true)

      // Another account's closure changes nothing here.
      host.restartAccount(B)
      await host.stopAccount(B)
      expect(following.running()).toEqual([])
      host.restartAccount(A)
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: false })
      await vi.waitFor(() => expect(host!.home()?.deviceId).toBeTruthy())
      host.restartAccount(A)
      expect(following.running()).toEqual([A])

      await host.stopAccount(A)
      await host.signOutAccount(A)
      await vi.waitFor(() => expect(existsSync(session(A))).toBe(false))
      expect(host.home()).toBeNull()
      signedIn = null
      await host.accountChanged()
      // The sign-out is a process of its own: it removes the sign-in and only then ends.
      await vi.waitFor(() => expect(following.running()).toEqual([]))
    } finally {
      await following.stopAll()
    }
  })

  // An app started again between preparing a closure and confirming it: the closure's fence outlived the process.
  it('starts the process of an account its closure holds as held, and restarts it to work once the closure is cancelled', async () => {
    const { createAccountProcessHost } = await hostModule()
    let held: Promise<boolean> = Promise.resolve(true)
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    const following = createAccountProcesses({ ...deps, deviceReported: () => host?.deviceReported() })
    host = createAccountProcessHost(following, () => A, () => mint, () => undefined, undefined, undefined, undefined, undefined, () => held)
    const launchedHeld = () => (JSON.parse(readFileSync(path.join(dir(A), 'launch.json'), 'utf8')) as { held: string }).held
    try {
      await host.accountChanged()
      expect(launchedHeld()).toBe('1')
      await vi.waitFor(() => expect(host!.home()?.deviceId).toBeTruthy())

      held = Promise.resolve(false)
      host.restartAccount(A)
      await vi.waitFor(() => expect(starts(A)).toHaveLength(2))
      await vi.waitFor(() => expect(host!.home()?.deviceId).toBeTruthy())
      expect(launchedHeld()).toBe('0')
      // One that works is left as it is.
      host.restartAccount(A)
      expect(host.home()?.deviceId).toBeTruthy()

      // Stopped while the fence was still being read: nothing starts.
      await host.stopAccount(A)
      const read = Promise.withResolvers<boolean>()
      held = read.promise
      host.restartAccount(A)
      await host.stopAccount(A)
      read.resolve(false)
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(following.running()).toEqual([])
      expect(starts(A)).toHaveLength(2)
    } finally {
      await following.stopAll()
    }
  })

  // The account before could not be killed at first: it runs still, so nothing else starts; the person is told once.
  it('starts the next account only once the one before has ended, however long that takes, and says so', async () => {
    const { createAccountProcessHost, PreviousAccountRunningError } = await hostModule()
    let signedIn: string | null = A
    let killable = false
    const spawn = ((command: string, args: string[], options: SpawnOptions) => {
      const child = coreSpawn(command, args, options)
      const kill = child.kill.bind(child)
      child.kill = (signal) => killable ? kill(signal) : !child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }))
      return child
    }) as NonNullable<AccountProcessesDeps['spawn']>
    const stubborn = createAccountProcesses({ ...deps, env: { ...deps.env, FAKE_IGNORE_EOF: '1' }, stopTimeoutMs: 40, spawn })
    const failures: [string, unknown][] = []
    const host = createAccountProcessHost(stubborn, () => signedIn, () => mint, (account, error) => failures.push([account, error]), undefined, undefined, undefined, 150)
    try {
      await host.accountChanged()
      signedIn = B
      const switching = host.accountChanged()
      await vi.waitFor(() => expect(failures).toHaveLength(1))
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(failures).toEqual([[B, expect.any(PreviousAccountRunningError)]])
      expect(stubborn.running()).toEqual([A])
      expect(starts(B)).toHaveLength(0)
      // Still coming, not given up: the page waits.
      expect(host.home()).toEqual({ accountId: B, deviceId: null, down: false })
      killable = true
      await switching
      expect(stubborn.running()).toEqual([B])
      expect(failures).toHaveLength(1)
    } finally {
      killable = true
      await stubborn.stopAll()
    }
  })

  // Review (round 2, P1-2): signing out is one way. A sign-out that fails is told to the person; the window stays signed
  // out and the account is not brought back; the account's next run finishes the sign-out first, or does not start.
  it('signs out one way: a failed sign-out is shown, nothing comes back, and the account\'s next run finishes it first', async () => {
    const { createAccountProcessHost } = await hostModule()
    const failures: unknown[] = []
    let signedIn: string | null = A
    const following = createAccountProcesses(deps)
    const host = createAccountProcessHost(following, () => signedIn, () => mint, (_account, error) => failures.push(error))
    await host.accountChanged()
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '7' }
    await expect(host.leave(null)).resolves.toBeUndefined()
    signedIn = null
    await host.accountChanged()
    await vi.waitFor(() => expect(failures).toHaveLength(1))
    expect(String(failures[0])).toContain('was not signed out: its sign-out exited with 7')
    expect(following.running()).toEqual([])
    await expect(host.deviceId()).resolves.toBeNull()
    // Signing in to A again while its sign-out still fails: it does not run past it.
    signedIn = A
    await host.accountChanged()
    expect(failures).toHaveLength(2)
    expect(String(failures[1])).toContain('was not signed out')
    expect(following.running()).toEqual([])
    expect(starts(A)).toHaveLength(1)
    // Once the sign-out can finish, A's next run finishes it, and starts signed out (it asks for a grant of its own).
    deps.env = { ...deps.env, FAKE_SIGNOUT_CODE: '' }
    signedIn = null
    await host.accountChanged()
    signedIn = A
    await host.accountChanged()
    expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true)
    expect(following.running()).toEqual([A])
    expect(readFileSync(session(A), 'utf8')).toBe(`grant-${mints}`)
    expect(mints).toBe(2)
    expect(failures).toHaveLength(2)
    await following.stopAll()
  })

  // Review (round 2, P1-2): a sign-out of A that fails (once) while the window signs in to B: B runs, A is not brought
  // back, though finishing its sign-out would now succeed; its sign-in stays to be removed before A next runs.
  it('runs only the account signed in now when the one before failed to sign out', async () => {
    const { createAccountProcessHost } = await hostModule()
    const failures: unknown[] = []
    let signedIn: string | null = A
    const following = createAccountProcesses(deps)
    const host = createAccountProcessHost(following, () => signedIn, () => mint, (_account, error) => failures.push(error))
    await host.accountChanged()
    deps.env = { ...deps.env, FAKE_SIGNOUT_FAIL_ONCE: '1' }
    await host.leave(null)
    signedIn = null
    await host.accountChanged()
    signedIn = B
    await host.leave(B)
    await host.accountChanged()
    await vi.waitFor(() => expect(failures).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(following.running()).toEqual([B])
    expect(starts(A)).toHaveLength(1)
    await expect(host.deviceId(A)).resolves.toBeNull()
    await following.stopAll()
  })

  // Review (round 4): a sign-out whose record cannot be written fails the leave step, and the window keeps its account.
  it('keeps the account when its sign-out cannot be recorded', async () => {
    const { createAccountProcessHost } = await hostModule()
    const failures: unknown[] = []
    const host = createAccountProcessHost(processes, () => A, () => mint, (_account, error) => failures.push(error))
    await host.accountChanged()
    writeFileSync(path.join(deps.userData, 'account-sign-outs'), 'not a directory')
    await expect(host.leave(null)).rejects.toThrow()
    expect(processes.running()).toEqual([A])
    await vi.waitFor(async () => expect(await host.deviceId()).toMatch(new RegExp(`^device-of-${A}-`)))
    rmSync(path.join(deps.userData, 'account-sign-outs'))
    await host.leave(null)
    await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true))
    expect(failures).toEqual([])
  })

  it('signs the account out at once while its process is starting, and shows no failure for the stop', async () => {
    const { createAccountProcessHost } = await hostModule()
    await processes.ensure(A, mint)
    await processes.stop(A)
    deps.env = { ...deps.env, FAKE_REPORT_MS: '300' }
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(createAccountProcesses(deps), () => signedIn, () => mint, (_account, error) => failures.push(error))
    const starting = host.accountChanged()
    await host.leave(null)
    signedIn = null
    await host.accountChanged()
    await starting
    await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'signed-out.json'))).toBe(true))
    expect(existsSync(session(A))).toBe(false)
    expect(failures).toEqual([])
  })

  // Review (P1-4): a run's grant comes from the sign-in when the run was asked for, not whoever is signed in when it asks.
  it('mints a run\'s grant from the sign-in it was started for, even once the window signed in as another', async () => {
    const { signInOf } = await hostModule()
    let signedIn = A
    const getAuth = async () => ({ userId: signedIn, accessToken: `token-of-${signedIn}` }) as never
    const forA = signInOf(A, getAuth)
    signedIn = B
    await expect(forA()).resolves.toMatchObject({ userId: A, accessToken: `token-of-${A}` })
    await expect(signInOf(A, getAuth)()).rejects.toThrow(`not ${A}'s`)
  })

  // Review (round 2, P1-3): the window's device is what its account process reported, read as it is now: never waited on.
  it('gives the window the device its account process reported, none before it did, and none once it signed out', async () => {
    const { createAccountProcessHost } = await hostModule()
    deps.env = { ...deps.env, FAKE_DEVICE_MS: '300' }
    let signedIn: string | null = A
    const failures: unknown[] = []
    const following = createAccountProcesses(deps)
    const host = createAccountProcessHost(following, () => signedIn, () => mint, (_account, error) => failures.push(error))
    await expect(host.deviceId()).resolves.toBeNull()
    await host.accountChanged()
    const running = await following.ready(A)!
    await expect(host.deviceId()).resolves.toBeNull()
    await vi.waitFor(async () => expect(await host.deviceId()).toBe(`device-of-${A}-${running.pid}`))
    await expect(host.deviceId(B)).resolves.toBeNull()
    await host.leave(null)
    // From the moment the sign-out begins, the window has no device of the account leaving.
    await expect(host.deviceId()).resolves.toBeNull()
    signedIn = null
    await host.accountChanged()
    await expect(host.deviceId()).resolves.toBeNull()
    expect(failures).toEqual([])
    await following.stopAll()
  })

  // Review (P1-a/P2): A, out, A, out, A, all before A's first process has stopped: the last sign-in gets one live process,
  // and the device the window reads is that process's, not one that was stopped.
  it('gives the last sign-in its own process when sign-ins and sign-outs queue up behind a stopping one', async () => {
    const { createAccountProcessHost } = await hostModule()
    deps.env = { ...deps.env, FAKE_STOP_MS: '300' }
    const slow = createAccountProcesses(deps)
    const failures: unknown[] = []
    let signedIn: string | null = A
    const host = createAccountProcessHost(slow, () => signedIn, () => mint, (_account, error) => failures.push(error))
    await host.accountChanged()
    const changes: Promise<void>[] = []
    for (const next of [null, A, null, A]) {
      if (next === null) changes.push(host.leave(null))
      signedIn = next
      changes.push(host.accountChanged())
    }
    await Promise.all(changes)
    const live = await slow.ready(A)!
    await vi.waitFor(async () => expect(await host.deviceId()).toBe(`device-of-${A}-${live.pid}`))
    expect(slow.running()).toEqual([A])
    // The first process, and the one the last sign-in started: the run cancelled in between never started.
    expect(starts(A)).toEqual([expect.any(String), String(live.pid)])
    expect(existsSync(session(A))).toBe(true)
    expect(failures.map(String)).toEqual([])
    await slow.stopAll()
  })

  // Review: ready and the device row are reported apart. One that serves and never reports its device gets the start's
  // budget, then nothing waits for it.
  it('says the account\'s process will not serve when it serves but reports no device in time', async () => {
    const { createAccountProcessHost } = await hostModule()
    deps.env = { ...deps.env, FAKE_DEVICE_MS: '600000' }
    const homes: unknown[] = []
    const processes = createAccountProcesses(deps)
    const host = createAccountProcessHost(processes, () => A, () => mint, () => undefined, (home) => homes.push(home), 50)
    try {
      await host.accountChanged()
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: false })
      await vi.waitFor(() => expect(host.home()?.down).toBe(true))
      expect(homes).toEqual([{ accountId: A, deviceId: null, down: false }, { accountId: A, deviceId: null, down: true }])
    } finally {
      await host.stopAll()
    }
  })

  it('tells the page the account\'s data is being moved once that takes long, until it is done; not another account\'s', async () => {
    const { createAccountProcessHost } = await hostModule()
    const homes: unknown[] = []
    const host = createAccountProcessHost(createAccountProcesses(deps), () => A, () => mint, () => undefined, (home) => homes.push(home))
    try {
      await host.accountChanged()
      const before = homes.length
      vi.useFakeTimers()
      await host.movingData(A, async () => { await vi.advanceTimersByTimeAsync(2_000) })
      await vi.advanceTimersByTimeAsync(10_000)
      await host.movingData(B, async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(homes.slice(before).filter(home => (home as { moving?: true }).moving)).toEqual([])
      await expect(host.movingData(A, async () => {
        await vi.advanceTimersByTimeAsync(5_000)
        expect(host.home()).toMatchObject({ accountId: A, moving: true })
        throw new Error('the disk')
      })).rejects.toThrow('the disk')
      expect(host.home()).not.toHaveProperty('moving')
    } finally {
      vi.useRealTimers()
      await host.stopAll()
    }
  })

  // The start that failed is tried again, so what the page asked waits for it: told that no process comes, the page's own
  // start read nothing, and stayed empty once the process served.
  it('keeps the account\'s process coming while a start that failed is tried again', async () => {
    const { createAccountProcessHost } = await hostModule()
    const makeDirectory = deps.makeDirectory
    let made = false
    const homes: unknown[] = []
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    const following = createAccountProcesses({ ...deps, makeDirectory: id => { if (!made) throw new Error('the directory is not made'); return makeDirectory(id) }, deviceReported: () => host?.deviceReported() })
    host = createAccountProcessHost(following, () => A, () => mint, () => undefined, (home) => homes.push(home), undefined, [20])
    try {
      await host.accountChanged()
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: false })
      made = true
      await vi.waitFor(() => expect(host!.home()?.deviceId).toMatch(/^device-of-acct-a-/))
      expect(homes).toEqual([{ accountId: A, deviceId: null, down: false }, host.home()])
    } finally {
      await host.stopAll()
    }
  })

  // Before: an account's process that crashed, or whose first start was offline (no grant), stayed gone until the app restarted.
  it('starts a process that ended by itself again, and is home again', async () => {
    const { createAccountProcessHost } = await hostModule()
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    const failures: unknown[] = []
    const homes: unknown[] = []
    const following = createAccountProcesses({ ...deps, deviceReported: () => host?.deviceReported(), exited: account => host?.exited(account) })
    host = createAccountProcessHost(following, () => A, () => mint, (_account, error) => failures.push(error), (home) => homes.push(home), undefined, [20])
    try {
      await host.accountChanged()
      await vi.waitFor(() => expect(host!.home()?.deviceId).toMatch(/^device-of-acct-a-/))
      const before = host.home()!.deviceId
      const told = homes.length
      process.kill((await following.ready(A)!).pid, 'SIGKILL')
      await vi.waitFor(() => {
        expect(host!.home()?.deviceId).toMatch(/^device-of-acct-a-/)
        expect(host!.home()?.deviceId).not.toBe(before)
      })
      // In between it was home no more, and coming: the page's requests wait for it. Read from what the window was
      // told, since the new process can report its device before a poll of the home gets to look.
      expect(homes[told]).toEqual({ accountId: A, deviceId: null, down: false })
      expect(starts(A)).toHaveLength(2)
      expect(failures).toEqual([])
    } finally {
      await host.stopAll()
    }
  })

  it('starts one that got no grant again until it does, telling the person once', async () => {
    const { createAccountProcessHost } = await hostModule()
    let offline = 3
    const mintOnline: MintGrant = async () => (offline-- > 0 ? { error: 'grantFailed', detail: 'offline' } : { deviceCode: 'grant-online' })
    let host: ReturnType<typeof createAccountProcessHost> | null = null
    const failures: unknown[] = []
    const following = createAccountProcesses({ ...deps, deviceReported: () => host?.deviceReported() })
    host = createAccountProcessHost(following, () => A, () => mintOnline, (_account, error) => failures.push(error), undefined, undefined, [10, 20])
    try {
      await host.accountChanged()
      expect(host.home()).toEqual({ accountId: A, deviceId: null, down: false })
      await vi.waitFor(() => expect(host!.home()?.deviceId).toMatch(/^device-of-acct-a-/), { timeout: 10_000 })
      expect(starts(A)).toHaveLength(4)
      expect(failures).toHaveLength(1)
    } finally {
      await host.stopAll()
    }
  })

  it('starts none again that was signed out or stopped by quitting', async () => {
    const { createAccountProcessHost } = await hostModule()
    deps.env = { ...deps.env, FAKE_FAIL: '1' }
    const failing = createAccountProcesses(deps)
    const host = createAccountProcessHost(failing, () => A, () => mint, () => undefined, undefined, undefined, [30])
    await host.accountChanged()
    await host.leave(null)
    await vi.waitFor(() => expect(existsSync(signedOutRecord(A))).toBe(false))
    const count = starts(A).length
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(starts(A)).toHaveLength(count)
    await host.stopAll()
  })

  it('shows on the window why an account cannot run', async () => {
    const { createAccountProcessHost, PreviousAccountRunningError, showAccountProcessFailure } = await hostModule()
    deps.makeDirectory = () => { throw new Error('the directory is not made') }
    const failures: unknown[] = []
    await createAccountProcessHost(createAccountProcesses(deps), () => A, () => mint, (_account, error) => failures.push(error)).accountChanged()
    expect(failures).toHaveLength(1)
    const shown: object[] = []
    const window = { isDestroyed: () => false }
    const copy = hostCatalog('en-US').accountProcess
    const dialog = { showMessageBox: async (_win: unknown, options: object) => { shown.push(options); return { response: 0, checkboxChecked: false } } }
    showAccountProcessFailure(failures[0], { window: () => window as never, copy: () => copy, dialog: dialog as never })
    showAccountProcessFailure(new Error('no report within 60000 ms'), { window: () => window as never, copy: () => copy, dialog: dialog as never })
    showAccountProcessFailure(new PreviousAccountRunningError(), { window: () => window as never, copy: () => copy, dialog: dialog as never })
    expect(shown).toEqual([
      { type: 'error', message: copy.title, detail: 'the directory is not made' },
      { type: 'error', message: copy.title, detail: 'no report within 60000 ms' },
      { type: 'warning', message: copy.previousRunning.title, detail: copy.previousRunning.detail },
    ])
  })
})

// Review (round 10, round 14): the window makes an account's directory (its shared session data split first) before the
// account's process starts; the process never makes it, so it opens the account's sessions where the window would.
it('makes an account\'s directory before its process starts, and starts it only once that is done', async () => {
  const making = Promise.withResolvers<void>()
  const slow = createAccountProcesses({ ...deps, makeDirectory: async (id) => { made.push([id, existsSync(dir(id))]); await making.promise } })
  try {
    const starting = slow.ensure(A, mint)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(made).toEqual([[A, false]])
    expect(slow.running()).toEqual([])
    making.resolve()
    await starting
    expect(starts(A)).toHaveLength(1)
  } finally {
    await slow.stopAll()
  }
})

// A process asks the window's keychain over the pipes it was started with (foundation/secrets/window-keys.ts).
describe('what a process asks of the window\'s keys', () => {
  const answers = (account: string) => existsSync(path.join(dir(account), 'keys.log'))
    ? readFileSync(path.join(dir(account), 'keys.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []

  it('is answered on its own pipe; a refusal carries a name, and neither is logged', async () => {
    const logged: unknown[] = [], keys = vi.fn(async (_method: unknown, value: unknown) => {
      if (value === `sealed-of-${B}`) throw Object.assign(new Error('secret-of-b'), { name: 'SecureStorageUnavailableError' })
      return `opened ${String(value)}`
    })
    const log = (...line: unknown[]) => void logged.push(line)
    const asking = createAccountProcesses({ ...deps, keys, log: { info: log, error: log }, env: { ...deps.env, FAKE_KEYS: '1' } })
    try {
      await Promise.all([asking.ensure(A, mint), asking.ensure(B, mint)])
      await vi.waitFor(() => expect([answers(A), answers(B)]).toEqual([
        [{ op: 'keys', id: 'k1', result: `opened sealed-of-${A}` }], [{ op: 'keys', id: 'k1', error: { name: 'SecureStorageUnavailableError' } }]]))
      expect(keys.mock.calls.sort()).toEqual([['open', `sealed-of-${A}`], ['open', `sealed-of-${B}`]].sort())
      expect(JSON.stringify(logged)).not.toMatch(/sealed-of|secret-of|opened/)
    } finally { await asking.stopAll() }
  })

  it('is refused once its account was left, while the next account\'s process is answered', async () => {
    const asked: unknown[] = []
    const asking = createAccountProcesses({ ...deps, stopTimeoutMs: 1_500, keys: async (_method, value) => { asked.push(value); return 'opened' }, env: { ...deps.env, FAKE_KEYS: 'leaving', FAKE_IGNORE_EOF: '1' } })
    try {
      await asking.ensure(A, mint)
      const left = asking.stop(A)
      await vi.waitFor(() => expect(existsSync(path.join(dir(A), 'asked-leaving'))).toBe(true))
      await left
      expect(asked).toEqual([])
      const next = createAccountProcesses({ ...deps, keys: async (_method, value) => { asked.push(value); return 'opened' }, env: { ...deps.env, FAKE_KEYS: '1' } })
      try {
        await next.ensure(B, mint)
        await vi.waitFor(() => expect(answers(B)).toEqual([{ op: 'keys', id: 'k1', result: 'opened' }]))
        expect(asked).toEqual([`sealed-of-${B}`])
      } finally { await next.stopAll() }
    } finally { await asking.stopAll() }
  })
})
