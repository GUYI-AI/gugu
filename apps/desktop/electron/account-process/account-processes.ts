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
 * `{ op: 'grant', grant }` when the process asks for one, later `{ op: 'sign-out' }`; its end stops the process. The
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

/** `deviceId`: the account's device on this computer as its process registered it (the row's only writer). */
export type RunningAccount = { accountId: string; pid: number; socket: string; deviceId: string | null; startedMs: number }

/**
 * A started process: `signingOut` once a sign-out was written to it (no grant is sent after that); `ending` once it is
 * being stopped (a start of the same account waits for it: two processes never hold one account's directory).
 */
type Entry = { child: ChildProcess; ready: Promise<RunningAccount>; exited: Promise<void>; signingOut: boolean; ending: Promise<void> | null }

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
  // An account signed back in while its process was stopping: the process that starts once that one has gone.
  const restarts = new Map<string, Promise<RunningAccount>>()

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

  function start(accountId: string): Entry {
    const t0 = Date.now()
    const directory = accountDirectory(deps.userData, accountId)
    const key = accountKey(accountId)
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
    child.stdin!.write(`${JSON.stringify({ account: accountId, directory, key })}\n`)
    const exited = new Promise<void>((resolve) => child.once('exit', (code, signal) => {
      deps.log.info('account process exited', { accountId, pid: child.pid, code, signal })
      if (entries.get(accountId)?.child === child) entries.delete(accountId)
      resolve()
    }))
    let granted = false
    const grant = async (): Promise<void> => {
      const minted = await deps.mintGrant({ hostname: os.hostname(), platform: process.platform, arch: process.arch, user: os.userInfo().username })
      if ('error' in minted) throw new Error(`no sign-in grant: ${minted.error}${minted.detail ? ` (${minted.detail})` : ''}`)
      // Signed out meanwhile: the sign-out took the grant's place on the channel, and nothing is signed in.
      if (entry.signingOut) return
      await writeLine(child, { op: 'grant', grant: minted.deviceCode })
      granted = true
    }
    const ready = readReport(child.stdio[3] as Readable, grant, exited, deps.readyTimeoutMs ?? 60_000).then(({ socket, deviceId }) => {
      const running = { accountId, pid: child.pid ?? -1, socket, deviceId, startedMs: Date.now() - t0 }
      deps.log.info('account process ready', { accountId, pid: running.pid, startedMs: running.startedMs, granted })
      return running
    }, (error: unknown) => {
      throw new Error(`The account process did not come up: ${error instanceof Error ? error.message : String(error)} (log: ${logFile})`)
    })
    const entry: Entry = { child, ready, exited, signingOut: false, ending: null }
    return entry
  }

  /**
   * Ends the process: a sign-out is written at once (the process holds it until it has said whether it serves, and takes
   * it in a grant's place), then the end of its control channel; killed if it outstays. A sign-out that cannot be
   * written (no process, or its channel already closed) is an error: the account is not signed out.
   */
  async function end(accountId: string, signOut: boolean): Promise<void> {
    // Signed back in while stopping: the end is the restarted process's, once it has said whether it serves.
    const restart = restarts.get(accountId)
    if (restart) {
      await restart.catch(() => undefined)
      return end(accountId, signOut)
    }
    const entry = entries.get(accountId)
    if (!entry) {
      if (signOut) throw new Error(`No process of account ${accountId} is running, so it was not signed out`)
      return
    }
    if (entry.ending) {
      // Already stopping: its channel is closed or closing, so a sign-out cannot reach it any more.
      if (signOut) await writeLine(entry.child, { op: 'sign-out' })
      return entry.ending
    }
    let delivered: Promise<void> = Promise.resolve()
    if (signOut) {
      entry.signingOut = true
      delivered = writeLine(entry.child, { op: 'sign-out' })
    }
    entry.ending = delivered.catch(() => undefined).then(() => stopEntry(accountId, entry))
    await Promise.all([delivered, entry.ending])
  }

  async function stopEntry(accountId: string, entry: Entry): Promise<void> {
    const { child } = entry
    if (!child.stdin!.writableEnded) child.stdin!.end()
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await Promise.race([entry.exited.then(() => true), delay(deps.stopTimeoutMs ?? 15_000).then(() => false)])
      if (!stopped) {
        deps.log.error('account process did not stop when its control channel closed; killing it', { accountId, pid: child.pid })
        child.kill('SIGKILL')
        await entry.exited
      }
    }
    if (entries.get(accountId) === entry) entries.delete(accountId)
  }

  /**
   * The account's running process, started when there is none, or once the one being stopped has gone. One that cannot
   * serve keeps its control channel: it is stopped as any other (sign-out, stop, quit), so a sign-out still reaches it.
   */
  function ensure(accountId: string): Promise<RunningAccount> {
    const waiting = restarts.get(accountId)
    if (waiting) return waiting
    const known = entries.get(accountId)
    if (known?.ending) {
      const restart = known.ending.then(() => {
        restarts.delete(accountId)
        return ensure(accountId)
      })
      restarts.set(accountId, restart)
      return restart
    }
    if (known) return known.ready
    let entry: Entry
    try {
      entry = start(accountId)
    } catch (error) {
      deps.log.error('account process failed to start', { accountId, error: String(error) })
      return Promise.reject(error)
    }
    entries.set(accountId, entry)
    entry.ready.catch((error: unknown) => deps.log.error('account process failed to start', { accountId, error: String(error) }))
    return entry.ready
  }

  return {
    ensure,

    /**
     * The account's process as it comes up: the one running or starting, or the one to start once the one stopping has
     * gone; never the one stopping. Null when there is none. Starts nothing.
     */
    ready(accountId: string): Promise<RunningAccount> | null {
      const restart = restarts.get(accountId)
      if (restart) return restart
      const known = entries.get(accountId)
      return known && !known.ending ? known.ready : null
    },

    /** Stops the account's process; its sign-in and data stay for its next start. */
    stop: (accountId: string): Promise<void> => end(accountId, false),

    /** The account signs out in its own process (the sign-in goes, the data stays), which then stops. */
    signOut: (accountId: string): Promise<void> => end(accountId, true),

    /** The account is closed: its process stops, then its whole directory and its key go. */
    async close(accountId: string): Promise<void> {
      await end(accountId, false)
      rmSync(accountDirectory(deps.userData, accountId), { recursive: true, force: true })
      rmSync(accountKeyFile(deps.userData, accountId), { force: true })
    },

    async stopAll(): Promise<void> {
      await Promise.all([...entries.keys()].map((accountId) => end(accountId, false)))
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
