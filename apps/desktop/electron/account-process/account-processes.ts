import type { ChildProcess } from 'node:child_process'
import { spawn as coreSpawn } from '@gugu/core/local/childProcess'
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { MintGrant } from '../server/ssh-install/runner'

/**
 * @@@account-processes - Each signed-in account's sessions run in a process of its own: the server entry's
 * `desktop-account` command (server-entry.ts), started here by the desktop window with Electron run as Node.
 *
 * What is whose (design §15): the window owns `userData/account-keys/<id>.enc` (the account's 32-byte key, sealed by the
 * system keychain) and hands the account process `userData/accounts/<id>` as its directory; it reads and writes nothing
 * in there.
 *
 * The process's stdin is the window's control channel and stays open: the first line `{ account, directory, key }`,
 * then `{ op: 'grant', grant }` when the process asks for one; its end stops the process. A sign-out is a process of its
 * own once the account's has stopped: first line `{ account, directory, signOut: true }`, signed out when it exits 0. The
 * process reports on file descriptor 3: `needs-grant` when it has no sign-in of its own yet, then when it serves
 * (`ready`, with its socket and its device id) or that it cannot (`failed`).
 */

export type Seal = {
  available(): boolean
  encrypt(plain: string): Buffer
  decrypt(sealed: Buffer): string
}

export type AccountProcessLog = {
  info(message: string, detail?: Record<string, unknown>): void
  error(message: string, detail?: Record<string, unknown>): void
}

export type AccountProcessesDeps = {
  /** The desktop's userData directory. */
  userData: string
  /** The built main bundle's directory, holding server.js and server-boot.cjs. */
  distDir: string
  execPath: string
  seal: Seal
  mintGrant: MintGrant
  log: AccountProcessLog
  env?: NodeJS.ProcessEnv
  spawn?: typeof coreSpawn
  readyTimeoutMs?: number
  stopTimeoutMs?: number
}

/** No system keychain to seal the account's key: the account process is never started without it (no plain fallback). */
export class KeychainUnavailableError extends Error {
  override readonly name = 'KeychainUnavailableError'
}

/** The window stopped the process (a stop, a sign-out, quitting) before it said whether it serves: no start failure. */
export class AccountProcessStoppedError extends Error {
  override readonly name = 'AccountProcessStoppedError'
}

/** `deviceId`: the account's device on this computer as its process registered it (the row's only writer). */
export type RunningAccount = { accountId: string; pid: number; socket: string; deviceId: string | null; startedMs: number }

/** A started process, until it has exited; `stopping` once the window stops it. */
type Entry = { child: ChildProcess; ready: Promise<RunningAccount>; exited: Promise<void>; stopping: boolean }

/**
 * What was last asked of an account; each binds to its own process. `run`: the process started for it (`entry` once
 * spawned; a run asked while the account is still ending starts once that end is done). `end`: the stop (and the
 * sign-out) of the process of the run before it, `settled` once done.
 */
type RunIntent = { kind: 'run'; entry: Entry | null; spawned: Promise<Entry>; ready: Promise<RunningAccount> }
type EndIntent = { kind: 'end'; done: Promise<void>; settled: boolean }

function checkedAccountId(accountId: string): string {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(accountId)) throw new Error(`not an account id: ${accountId}`)
  return accountId
}

export function accountDirectory(userData: string, accountId: string): string {
  return path.join(userData, 'accounts', checkedAccountId(accountId))
}

function accountKeyFile(userData: string, accountId: string): string {
  return path.join(userData, 'account-keys', `${checkedAccountId(accountId)}.enc`)
}

export function createAccountProcesses(deps: AccountProcessesDeps) {
  const spawn = deps.spawn ?? coreSpawn
  const entries = new Map<string, Entry>()
  const intents = new Map<string, RunIntent | EndIntent>()
  const stopTimeoutMs = deps.stopTimeoutMs ?? 15_000

  /** The account's key: made once, kept only sealed by the system keychain in the window's own directory. */
  function accountKey(accountId: string): string {
    if (!deps.seal.available()) throw new KeychainUnavailableError('The system keychain is not available, so no account key can be kept')
    const file = accountKeyFile(deps.userData, accountId)
    if (existsSync(file)) return deps.seal.decrypt(readFileSync(file))
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const key = randomBytes(32).toString('base64')
    writeFileSync(file, deps.seal.encrypt(key), { mode: 0o600 })
    return key
  }

  /** The account's process, its first line written; `exited` gives how it ended. */
  function spawnAccount(accountId: string, first: object) {
    const logFile = path.join(deps.userData, 'logs', `account-process-${accountId}.log`)
    mkdirSync(path.dirname(logFile), { recursive: true })
    const logFd = openSync(logFile, 'a', 0o600)
    const child = spawn(deps.execPath, [
      '--require', path.join(deps.distDir, 'server-boot.cjs'), path.join(deps.distDir, 'server.js'), 'desktop-account',
    ], {
      env: { ...(deps.env ?? process.env), ELECTRON_RUN_AS_NODE: '1', GUGU_SERVER_HOME: path.join(deps.userData, 'account-processes') },
      stdio: ['pipe', logFd, logFd, 'pipe'],
    })
    closeSync(logFd)
    child.stdin!.on('error', () => undefined)
    child.stdin!.write(`${JSON.stringify({ account: accountId, directory: accountDirectory(deps.userData, accountId), ...first })}\n`)
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once('exit', (code, signal) => {
      deps.log.info('account process exited', { accountId, pid: child.pid, code, signal })
      resolve({ code, signal })
    }))
    return { child, exited, logFile }
  }

  function start(accountId: string): Entry {
    const t0 = Date.now()
    const { child, exited: ended, logFile } = spawnAccount(accountId, { key: accountKey(accountId) })
    const exited = ended.then(() => {
      if (entries.get(accountId)?.child === child) entries.delete(accountId)
    })
    let granted = false
    const grant = async (): Promise<void> => {
      const minted = await deps.mintGrant({ hostname: os.hostname(), platform: process.platform, arch: process.arch, user: os.userInfo().username })
      if ('error' in minted) throw new Error(`no sign-in grant: ${minted.error}${minted.detail ? ` (${minted.detail})` : ''}`)
      // Stopped meanwhile (a sign-out): nothing is signed in, and nothing will be.
      if (entry.stopping) return
      await writeLine(child, { op: 'grant', grant: minted.deviceCode })
      granted = true
    }
    const ready = readReport(child.stdio[3] as Readable, grant, exited, deps.readyTimeoutMs ?? 60_000).then(({ socket, deviceId }) => {
      const running = { accountId, pid: child.pid ?? -1, socket, deviceId, startedMs: Date.now() - t0 }
      deps.log.info('account process ready', { accountId, pid: running.pid, startedMs: running.startedMs, granted })
      return running
    }, (error: unknown) => {
      if (entry.stopping) throw new AccountProcessStoppedError(`The account process of ${accountId} was stopped before it served`)
      throw new Error(`The account process did not come up: ${error instanceof Error ? error.message : String(error)} (log: ${logFile})`)
    })
    const entry: Entry = { child, ready, exited, stopping: false }
    return entry
  }

  /** Closes the process's control channel, which stops it; killed if it outstays. Done once it has exited. */
  async function stopEntry(accountId: string, entry: Entry): Promise<void> {
    const { child } = entry
    entry.stopping = true
    if (!child.stdin!.writableEnded) child.stdin!.end()
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await Promise.race([entry.exited.then(() => true), delay(stopTimeoutMs).then(() => false)])
      if (!stopped) {
        deps.log.error('account process did not stop when its control channel closed; killing it', { accountId, pid: child.pid })
        child.kill('SIGKILL')
        await entry.exited
      }
    }
    if (entries.get(accountId) === entry) entries.delete(accountId)
  }

  /**
   * The sign-out, once no process of the account runs: a process of its own that removes the account's sign-in in its
   * directory (the sessions and data stay) and exits; signed out only when it exits 0. It needs no key and loads nothing.
   */
  async function clearSignIn(accountId: string): Promise<void> {
    const { child, exited, logFile } = spawnAccount(accountId, { signOut: true })
    child.stdin!.end()
    const outcome = await Promise.race([exited, delay(stopTimeoutMs).then(() => null)])
    if (outcome === null) {
      child.kill('SIGKILL')
      await exited
      throw new Error(`The account was not signed out: its sign-out did not finish within ${stopTimeoutMs} ms (log: ${logFile})`)
    }
    if (outcome.code !== 0) {
      throw new Error(`The account was not signed out: its sign-out exited with ${String(outcome.code ?? outcome.signal)} (log: ${logFile})`)
    }
  }

  /**
   * The process of the account's latest run: started when there is none (or the last one has exited), or once the
   * account's latest end is done. Every caller after the same run gets that run's process.
   */
  function ensure(accountId: string): Promise<RunningAccount> {
    const last = intents.get(accountId)
    if (last?.kind === 'run' && (last.entry === null || entries.get(accountId) === last.entry)) return last.ready
    const intent = { kind: 'run', entry: null } as RunIntent
    const startNow = (): Entry => {
      const entry = start(accountId)
      entries.set(accountId, entry)
      intent.entry = entry
      return entry
    }
    if (last?.kind === 'end' && !last.settled) intent.spawned = last.done.catch(() => undefined).then(startNow)
    else {
      try {
        intent.spawned = Promise.resolve(startNow())
      } catch (error) {
        intent.spawned = Promise.reject(error)
      }
    }
    intent.ready = intent.spawned.then((entry) => entry.ready)
    intents.set(accountId, intent)
    // One that cannot serve keeps its control channel: it is stopped as any other (stop, sign-out, quit).
    intent.ready.catch((error: unknown) => {
      if (!(error instanceof AccountProcessStoppedError)) deps.log.error('account process failed to start', { accountId, error: String(error) })
    })
    return intent.ready
  }

  /**
   * Ends the process of the account's latest run (waiting for it to be started if it is still to be), then, for a
   * sign-out, clears the account's sign-in (clearSignIn). Bound to that run: a run asked later gets a process of its own,
   * started once this end is done.
   */
  function end(accountId: string, signOut: boolean): Promise<void> {
    const last = intents.get(accountId)
    const before = last?.kind === 'end' && !last.settled ? last.done.catch(() => undefined) : Promise.resolve()
    const process = last?.kind === 'run' ? last.spawned.catch(() => null) : Promise.resolve(null)
    // Its process is stopping from now on: no grant goes to it after this.
    if (last?.kind === 'run' && last.entry) last.entry.stopping = true
    const intent = { kind: 'end', settled: false } as EndIntent
    intent.done = Promise.all([before, process]).then(async ([, entry]) => {
      if (entry) await stopEntry(accountId, entry)
      if (signOut) await clearSignIn(accountId)
    }).finally(() => {
      intent.settled = true
    })
    intents.set(accountId, intent)
    return intent.done
  }

  return {
    ensure,

    /** The process of the account's latest run as it comes up; null when the account was last stopped or never run. Starts nothing. */
    ready(accountId: string): Promise<RunningAccount> | null {
      const last = intents.get(accountId)
      if (last?.kind !== 'run') return null
      return last.entry === null || entries.get(accountId) === last.entry ? last.ready : null
    },

    /** Stops the account's process; its sign-in and data stay for its next start. */
    stop: (accountId: string): Promise<void> => end(accountId, false),

    /** Stops the account's process, then signs it out (the sign-in goes, the sessions and data stay). */
    signOut: (accountId: string): Promise<void> => end(accountId, true),

    /** The account is closed: its process stops, then its whole directory and its key go. */
    async close(accountId: string): Promise<void> {
      await end(accountId, false)
      rmSync(accountDirectory(deps.userData, accountId), { recursive: true, force: true })
      rmSync(accountKeyFile(deps.userData, accountId), { force: true })
    },

    async stopAll(): Promise<void> {
      await Promise.all([...new Set([...intents.keys(), ...entries.keys()])].map((accountId) => end(accountId, false)))
    },

    running(): string[] {
      return [...entries.keys()]
    },
  }
}

export type AccountProcesses = ReturnType<typeof createAccountProcesses>

/** One line on the process's control channel; rejects when it cannot be written (the channel closed, the process gone). */
function writeLine(child: ChildProcess, line: object): Promise<void> {
  const stdin = child.stdin!
  if (!stdin.writable) return Promise.reject(new Error(`The account process's control channel is closed: ${JSON.stringify(line).slice(0, 40)} was not sent`))
  return new Promise((resolve, reject) => stdin.write(`${JSON.stringify(line)}\n`, (error) => (error ? reject(error) : resolve())))
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}

/**
 * The process's reports until it serves: `needs-grant` is answered with a grant; `ready` gives its socket; `failed`, its
 * exit first, a grant that cannot be had, or no `ready` in time fail.
 */
function readReport(reports: Readable, grant: () => Promise<void>, exited: Promise<void>, timeoutMs: number): Promise<{ socket: string; deviceId: string | null }> {
  return new Promise((resolve, reject) => {
    const lines = createJsonlReader({ input: reports })
    const timer = setTimeout(() => finish(new Error(`no report within ${timeoutMs} ms`)), timeoutMs)
    timer.unref()
    const finish = (outcome: Error | { socket: string; deviceId: string | null }): void => {
      clearTimeout(timer)
      lines.close()
      if (outcome instanceof Error) reject(outcome)
      else resolve(outcome)
    }
    lines.on('line', (line: string) => {
      const report = JSON.parse(line) as { event?: unknown; socket?: unknown; deviceId?: unknown; error?: unknown }
      if (report.event === 'needs-grant') grant().catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))))
      else if (report.event === 'ready' && typeof report.socket === 'string' && (typeof report.deviceId === 'string' || report.deviceId === null)) {
        finish({ socket: report.socket, deviceId: report.deviceId })
      } else finish(new Error(report.event === 'failed' ? `it cannot serve: ${String(report.error)}` : `unexpected report ${line}`))
    })
    void exited.then(() => finish(new Error('it exited before it served')))
  })
}
