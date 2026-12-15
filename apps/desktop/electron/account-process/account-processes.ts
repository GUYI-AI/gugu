import type { ChildProcess } from 'node:child_process'
import { spawn as coreSpawn } from '@gugu/core/local/childProcess'
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { MachineFacts } from '../foundation/machine-facts'
import type { MintGrant } from '../server/ssh-install/runner'
import { DEFAULT_RUNTIME_STOP_TIMEOUT_MS } from '../runtime-quit'
import { ifPresent, removeStoredFile, signOutRecordBeside, storedPathPresent } from '../foundation/server/stored-path'

/**
 * @@@account-processes - Each signed-in account's sessions run in a process of its own: the server entry's
 * `desktop-account` command (server-entry.ts), started here by the desktop window with Electron run as Node.
 *
 * What is whose (design §15): the window owns `userData/account-keys/<id>.enc` (the account's 32-byte key, sealed by the
 * system keychain) and `userData/account-sign-outs/<id>` (the account was signed out: its sign-in is still to be
 * removed), and hands the account process `userData/accounts/<id>` as its directory; it reads and writes nothing in there.
 *
 * The process's stdin is the window's control channel and stays open: the first line `{ account, directory, key, facts }`,
 * then `{ op: 'grant', grant }` when requested, then whole `{ op: 'facts', facts }` updates. EOF stops it.
 * A separate sign-out process takes `{ account, directory, signOut: true, generation }` after the account stops.
 * The account process reports on file descriptor 3: `needs-grant` when it has no sign-in of its own yet, then when it serves
 * (`ready`, with its socket) or that it cannot (`failed`), and `device` once its device row is known.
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
  facts(): MachineFacts
  log: AccountProcessLog
  env?: NodeJS.ProcessEnv
  spawn?: typeof coreSpawn
  readyTimeoutMs?: number
  /** How long a process may take to stop (or a sign-out to finish) before it is killed. */
  stopTimeoutMs?: number
  /** A process reported its device row (`device(accountId)` has it from now on). */
  deviceReported?: (accountId: string) => void
}

/** No system keychain to seal the account's key: the account process is never started without it (no plain fallback). */
export class KeychainUnavailableError extends Error {
  override readonly name = 'KeychainUnavailableError'
}

/** The window stopped the process (a stop, a sign-out, quitting) before it said whether it serves: no start failure. */
export class AccountProcessStoppedError extends Error {
  override readonly name = 'AccountProcessStoppedError'
}

export class AccountClosingError extends Error {
  override readonly name = 'AccountClosingError'
}

export type RunningAccount = { accountId: string; pid: number; socket: string; startedMs: number }

/** How a child ended: it exited, or it could not be started at all (no `exit` follows a spawn failure). */
type Ended = { code: number | null; signal: NodeJS.Signals | null } | { spawnError: Error }

/**
 * A process of the account, until it has ended: its account process, or its sign-out process. One at a time per account
 * (each in its place in the account's chain), and every one of them stops the same way (stopEntry). `stop()` marks it
 * stopping from now on.
 */
type Proc = {
  child: ChildProcess
  ended: Promise<Ended>
  stopping: boolean
  stop(): void
}

/**
 * A started account process. `device`: its device row once it reported it (design §12: the row's only writer), null
 * until then. Stopping, no grant goes to it, and its start no longer comes up.
 */
type Entry = Proc & {
  ready: Promise<RunningAccount>
  device: string | null
}

/**
 * What was last asked of an account; each binds to its own process. `run`: the process started for it — `entry` once
 * spawned, after the account's end before it is done and its sign-in removed if it was signed out; an end asked before
 * it was spawned cancels it, and a run whose process does not come up or ends by itself is ended as any other. `end`:
 * the stop (and the sign-out) of the process of the run before it, `settled` once done.
 */
type RunIntent = {
  kind: 'run'
  entry: Entry | null
  cancelled: boolean
  spawned: Promise<Entry>
  ready: Promise<RunningAccount>
}
/** A hold allows sign-out but no run until explicit resume. Deleted admits neither, even during cleanup. */
type EndIntent = { kind: 'end' | 'held' | 'deleted'; done: Promise<void>; settled: boolean }

function checkedAccountId(accountId: string): string {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(accountId)) throw new Error(`not an account id: ${accountId}`)
  return accountId
}

export function accountDirectory(userData: string, accountId: string): string {
  return path.join(userData, 'accounts', checkedAccountId(accountId))
}

export function accountKeyFile(userData: string, accountId: string): string {
  return path.join(userData, 'account-keys', `${checkedAccountId(accountId)}.enc`)
}

/**
 * The window's record that the account was signed out, holding that sign-out's generation; it goes once the account's
 * sign-in is removed (clearSignIn).
 */
function signedOutRecord(userData: string, accountId: string): string {
  return signOutRecordBeside(accountDirectory(userData, accountId))
}

const noop = (): void => undefined

/** A stop (or sign-out) gets this long before the process is killed: quitting, inside the app's quit phase. */
export const ACCOUNT_STOP_TIMEOUT_MS = DEFAULT_RUNTIME_STOP_TIMEOUT_MS - 1_000

export function createAccountProcesses(deps: AccountProcessesDeps) {
  const spawn = deps.spawn ?? coreSpawn
  const entries = new Map<string, Proc>()
  const intents = new Map<string, RunIntent | EndIntent>()
  const stopTimeoutMs = deps.stopTimeoutMs ?? ACCOUNT_STOP_TIMEOUT_MS
  // Quitting (stopAll): final, nothing starts any more.
  let quitting = false

  /** The account's key: made once, kept only sealed by the system keychain in the window's own directory. */
  function accountKey(accountId: string): string {
    if (!deps.seal.available()) throw new KeychainUnavailableError('The system keychain is not available, so no account key can be kept')
    const file = accountKeyFile(deps.userData, accountId)
    if (storedPathPresent(file)) return deps.seal.decrypt(readFileSync(file))
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const key = randomBytes(32).toString('base64')
    writeFileSync(file, deps.seal.encrypt(key), { mode: 0o600 })
    return key
  }

  /** The account's process, its first line written; `ended` settles once, however it ends. */
  function spawnAccount(accountId: string, first: object): { child: ChildProcess; ended: Promise<Ended>; logFile: string } {
    const logFile = path.join(deps.userData, 'logs', `account-process-${accountId}.log`)
    mkdirSync(path.dirname(logFile), { recursive: true })
    const logFd = openSync(logFile, 'a', 0o600)
    let child: ChildProcess
    try {
      child = spawn(deps.execPath, [
        '--require', path.join(deps.distDir, 'server-boot.cjs'), path.join(deps.distDir, 'server.js'), 'desktop-account',
      ], {
        env: { ...(deps.env ?? process.env), ELECTRON_RUN_AS_NODE: '1', GUGU_SERVER_HOME: path.join(deps.userData, 'account-processes') },
        stdio: ['pipe', logFd, logFd, 'pipe'],
      })
    } finally {
      // The child has its own copy: the window keeps none.
      closeSync(logFd)
    }
    const ended = new Promise<Ended>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      child.once('error', (error) => resolve({ spawnError: error }))
    })
    void ended.then((outcome) => deps.log.info('account process ended', { accountId, pid: child.pid, ...('spawnError' in outcome ? { spawnError: outcome.spawnError.message } : outcome) }))
    child.stdin!.on('error', noop)
    child.stdin!.write(`${JSON.stringify({ account: accountId, directory: accountDirectory(deps.userData, accountId), ...first })}\n`)
    return { child, ended, logFile }
  }

  /** Both stops and sign-outs finish only after the registered process has ended. */
  async function finishEntry(accountId: string, entry: Proc, why: string): Promise<{ outcome: Ended; killed: boolean }> {
    const outcome = await Promise.race([entry.ended, delay(stopTimeoutMs).then(() => null)])
    if (!outcome) {
      deps.log.error(`account process ${why}; killing it`, { accountId, pid: entry.child.pid })
      entry.child.kill('SIGKILL')
    }
    const ended = outcome ?? await entry.ended
    if (entries.get(accountId) === entry) entries.delete(accountId)
    return { outcome: ended, killed: !outcome }
  }

  /**
   * Starts the account's process. `mint`: the sign-in grant it gets if it asks for one, bound to the sign-in this run is
   * for (the caller's), never whoever is signed in to the window by the time it asks. `over`: it did not come up, or
   * ended by itself (not stopped): its run is to be ended.
   */
  function start(accountId: string, mint: MintGrant, over: () => void): Entry {
    const t0 = Date.now()
    const { child, ended, logFile } = spawnAccount(accountId, { key: accountKey(accountId), facts: deps.facts() })
    const ready = Promise.withResolvers<RunningAccount>()
    let settled = false
    // Not coming up (it cannot serve, no grant, no report in time): that run is over.
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ready.reject(entry.stopping
        ? new AccountProcessStoppedError(`The account process of ${accountId} was stopped before it served`)
        : new Error(`The account process did not come up: ${error.message} (log: ${logFile})`))
      if (!entry.stopping) over()
    }
    const timer = setTimeout(() => fail(new Error(`no report within ${deps.readyTimeoutMs ?? 60_000} ms`)), deps.readyTimeoutMs ?? 60_000)
    timer.unref()
    let granted = false
    const grant = async (): Promise<void> => {
      const minted = await mint({ hostname: os.hostname(), platform: process.platform, arch: process.arch, user: os.userInfo().username })
      if ('error' in minted) throw new Error(`no sign-in grant: ${minted.error}${minted.detail ? ` (${minted.detail})` : ''}`)
      // Stopped meanwhile (a sign-out): nothing is signed in, and nothing will be.
      if (entry.stopping) return
      await writeLine(child, { op: 'grant', grant: minted.deviceCode })
      granted = true
    }
    const reports = createJsonlReader({ input: child.stdio[3] as Readable })
    reports.on('line', (line: string) => {
      let report: { event?: unknown; socket?: unknown; deviceId?: unknown; error?: unknown }
      try {
        report = JSON.parse(line) as typeof report
      } catch {
        return fail(new Error(`unreadable report ${line.slice(0, 80)}`))
      }
      if (report.event === 'device' && typeof report.deviceId === 'string') {
        if (entry.stopping) return
        entry.device = report.deviceId
        return deps.deviceReported?.(accountId)
      }
      if (report.event === 'needs-grant') return void grant().catch((error: unknown) => fail(error instanceof Error ? error : new Error(String(error))))
      if (report.event === 'ready' && typeof report.socket === 'string') {
        if (entry.stopping || settled) return fail(new Error('it reported after it was stopped'))
        settled = true
        clearTimeout(timer)
        const running = { accountId, pid: child.pid ?? -1, socket: report.socket, startedMs: Date.now() - t0 }
        deps.log.info('account process ready', { accountId, pid: running.pid, startedMs: running.startedMs, granted })
        return ready.resolve(running)
      }
      fail(new Error(report.event === 'failed' ? `it cannot serve: ${String(report.error)}` : `unexpected report ${line.slice(0, 80)}`))
    })
    const entry: Entry = {
      child,
      ended,
      ready: ready.promise,
      device: null,
      stopping: false,
      stop() {
        entry.stopping = true
        entry.device = null
        fail(new Error('stopped'))
      },
    }
    void ended.then((outcome) => {
      reports.close()
      if (entries.get(accountId) === entry) entries.delete(accountId)
      entry.device = null
      const byItself = !entry.stopping
      fail(new Error('spawnError' in outcome ? `it could not be started: ${outcome.spawnError.message}` : 'it exited before it served'))
      if (byItself) over()
    })
    return entry
  }

  /** Closes the process's control channel, which stops it; killed if it outstays. Done once it has ended. */
  async function stopEntry(accountId: string, entry: Proc): Promise<void> {
    entry.stop()
    if (!entry.child.stdin!.writableEnded) entry.child.stdin!.end()
    await finishEntry(accountId, entry, 'did not stop when its control channel closed')
  }

  /**
   * Makes the account's directory agree with the window's record that it was signed out, once no process of the account
   * runs: a process of its own, holding the account's lock, removes the account's sign-in there (the sessions and data
   * stay) and exits; only when it exits 0 is the record dropped. It needs no key and loads nothing. It is a process of
   * the account as any other: in
   * `entries` while it runs, stopped as the others (quitting) — a stopped sign-out is not a failure, its record stays and
   * the account's next run does it. Quitting, none starts.
   */
  async function clearSignIn(accountId: string): Promise<void> {
    // The sign-out removes the sign-in only while this record, of this generation, is still there (signOutAlone).
    const record = signedOutRecord(deps.userData, accountId)
    const generation = ifPresent(() => readFileSync(record, 'utf8'))
    // None: a sign-out queued before it already removed the sign-in for it.
    if (generation === undefined) return
    if (quitting) throw new AccountProcessStoppedError(`The app is quitting: the sign-out of ${accountId} is done at its next start`)
    const { child, ended, logFile } = spawnAccount(accountId, { signOut: true, generation })
    const signOut: Proc = { child, ended, stopping: false, stop() { signOut.stopping = true } }
    entries.set(accountId, signOut)
    const { outcome, killed } = await finishEntry(accountId, signOut, 'did not finish its sign-out')
    if (!killed && !('spawnError' in outcome) && outcome.code === 0) {
      // A later sign-out's record (another generation) is that one's to drop.
      if (ifPresent(() => readFileSync(record, 'utf8')) === generation) removeStoredFile(record)
      return
    }
    if (signOut.stopping) throw new AccountProcessStoppedError(`The sign-out of ${accountId} was stopped: it is done at its next start`)
    if (killed) throw new Error(`The account was not signed out: its sign-out did not finish in time (log: ${logFile})`)
    if ('spawnError' in outcome) throw new Error(`The account was not signed out: its sign-out could not be started: ${outcome.spawnError.message}`)
    throw new Error(`The account was not signed out: its sign-out exited with ${String(outcome.code ?? outcome.signal)} (log: ${logFile})`)
  }

  /** The account's latest run, while its process is to come, coming or running: one that is over has been ended. */
  function liveRun(accountId: string): RunIntent | null {
    const last = intents.get(accountId)
    return !quitting && last?.kind === 'run' ? last : null
  }

  /**
   * The process of the account's latest run: started when there is none, once the account's latest end is done and, if
   * the window's record says it was signed out, its sign-in removed (clearSignIn) — one that cannot be removed fails the
   * run, which never runs on the old sign-in. Every caller after the same run gets that run's process. Quitting, nothing
   * starts.
   */
  function ensure(accountId: string, mint: MintGrant): Promise<RunningAccount> {
    if (quitting) return Promise.reject(new AccountProcessStoppedError(`The app is quitting: the account process of ${accountId} is not started`))
    const live = liveRun(accountId)
    if (live) return live.ready
    const last = intents.get(accountId)
    if (last?.kind === 'held' || last?.kind === 'deleted') return Promise.reject(new AccountClosingError('This account is held for closure'))
    const after = last?.kind === 'end' && !last.settled ? last.done.catch(noop) : null
    const intent = { kind: 'run', entry: null, cancelled: false } as unknown as RunIntent
    const stopped = () => new AccountProcessStoppedError(`The account process of ${accountId} was stopped before it started`)
    // Its process did not come up, or ended by itself: the run ends as any other, and a later one starts afresh.
    const over = (): void => {
      if (intents.get(accountId) === intent) end(accountId, 'stop').catch(noop)
    }
    intent.spawned = (async () => {
      if (after) {
        await after
        if (intent.cancelled) throw stopped()
      }
      // A sign-out the window recorded and did not finish: done first, or this run fails (never runs on the old sign-in).
      await clearSignIn(accountId)
      if (intent.cancelled) throw stopped()
      const entry = start(accountId, mint, over)
      entries.set(accountId, entry)
      intent.entry = entry
      return entry
    })()
    intent.ready = intent.spawned.then((entry) => entry.ready)
    intents.set(accountId, intent)
    intent.spawned.catch(() => {
      // Not started at all (no keychain, cancelled, its sign-in not removed): nothing of it is left for a later run.
      if (intents.get(accountId) === intent) intents.delete(accountId)
    })
    intent.ready.catch((error: unknown) => {
      if (!(error instanceof AccountProcessStoppedError)) deps.log.error('account process failed to start', { accountId, error: String(error) })
    })
    return intent.ready
  }

  /**
   * Ends the process of the account's latest run (a run still queued is cancelled and never starts), then, for a
   * sign-out, clears the account's sign-in (clearSignIn). A run asked later gets a process of its own, started once this
   * end is done.
   */
  function end(accountId: string, action: 'stop' | 'signOut' | 'hold' | 'delete'): Promise<void> {
    const last = intents.get(accountId)
    if (last?.kind === 'deleted') return last.done
    let before: Promise<void> = last && last.kind !== 'run' && !last.settled ? last.done.catch(noop) : Promise.resolve()
    let entry: Entry | null = null
    if (last?.kind === 'run' && last.entry) {
      entry = last.entry
      entry.stop()
    } else if (last?.kind === 'run') {
      last.cancelled = true
      before = last.spawned.then(noop, noop)
    }
    const kind = action === 'delete' ? 'deleted' : action === 'hold' || last?.kind === 'held' ? 'held' : 'end'
    const intent = { kind, settled: false } as EndIntent
    intent.done = before.then(async () => {
      if (entry) await stopEntry(accountId, entry)
      if (action === 'signOut') await clearSignIn(accountId)
    }).finally(() => {
      intent.settled = true
    })
    intents.set(accountId, intent)
    return intent.done
  }

  return {
    ensure,

    factsChanged(): void {
      // Only a live run takes facts. A sign-out may own the same entry slot while a run is queued.
      for (const [accountId, intent] of intents) {
        if (intent.kind !== 'run' || !intent.entry) continue
        const entry = intent.entry
        // The line after a grant request is reserved for the grant.
        void entry.ready.then(async () => {
          if (entries.get(accountId) === entry && !entry.stopping) {
            await writeLine(entry.child, { op: 'facts', facts: deps.facts() })
          }
        }, () => undefined).catch((error: unknown) => {
          deps.log.error('cannot update account machine facts', { accountId, error: String(error) })
        })
      }
    },

    hold: (accountId: string) => end(accountId, 'hold'),
    // The preceding intent awaits finishEntry even for a sign-out or a retry before a queued run.
    markDeleted: (accountId: string) => end(accountId, 'delete'),
    isHeld: (accountId: string) => intents.get(accountId)?.kind === 'held',
    resume(accountId: string): void {
      const last = intents.get(accountId)
      if (last?.kind !== 'held' || !last.settled) throw new AccountClosingError('This account cannot resume')
      last.kind = 'end'
    },

    /** The process of the account's latest run as it comes up; null when the account was last stopped or never run. Starts nothing. */
    ready(accountId: string): Promise<RunningAccount> | null {
      return liveRun(accountId)?.ready ?? null
    },

    /** The device row the account's latest run's process reported: null until it has, and once it is stopped or ended. */
    device(accountId: string): string | null {
      return liveRun(accountId)?.entry?.device ?? null
    },

    /** Stops the account's process; its sign-in and data stay for its next start. */
    stop: (accountId: string): Promise<void> => end(accountId, 'stop'),

    /**
     * Signs the account out: first recorded in the window's own record (the decision) — a record that cannot be written
     * throws here, before anything else happens, and the account is not signed out — then its process stops and its
     * sign-in is removed (clearSignIn). Until that is done — failed, or stopped by quitting — the record stays, and the
     * account's next run removes its sign-in first.
     */
    signOut(accountId: string): Promise<void> {
      if (intents.get(accountId)?.kind === 'deleted') return Promise.reject(new AccountClosingError('This account has been deleted'))
      const record = signedOutRecord(deps.userData, accountId)
      mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 })
      writeFileSync(record, randomBytes(16).toString('hex'), { mode: 0o600 })
      return end(accountId, 'signOut')
    },

    /**
     * Quitting, final: nothing starts any more, and every process of every account — account processes and sign-outs
     * under way — stops (killed if it outstays the stop timeout). A stopped sign-out keeps its record for the next start.
     */
    async stopAll(): Promise<void> {
      quitting = true
      for (const intent of intents.values()) if (intent.kind === 'run' && !intent.entry) intent.cancelled = true
      // liveRun hides stopping processes. Keep the chain so deletion can still drain a sign-out and stay final.
      await Promise.all([...entries].map(([accountId, entry]) => stopEntry(accountId, entry)))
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
  if (!stdin.writable) return Promise.reject(new Error('The account process control channel is closed'))
  return new Promise((resolve, reject) => stdin.write(`${JSON.stringify(line)}\n`, (error) => (error ? reject(error) : resolve())))
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}
