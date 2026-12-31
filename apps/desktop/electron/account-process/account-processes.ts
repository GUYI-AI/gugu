import type { ChildProcess } from 'node:child_process'
import { spawn as coreSpawn } from '@gugu/core/local/childProcess'
import { resolveGuguHome } from '@gugu/core'
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { MintGrant } from '../server/ssh-install/runner'
import { applyAccountEnv, killAccountTmuxServer } from '../server/server-layout'
import { DEFAULT_RUNTIME_STOP_TIMEOUT_MS } from '../runtime-quit'
import { ifPresent, removeStoredFile, signOutRecordBeside } from '../server/stored-path'
import { sessionDataDirFor } from '../../shared/session-layout'
import type { WindowAppearance } from '../foundation/window-appearance'
import type { VoiceCallAnnouncement } from '../account-ready'
import type { Contribution, ContributionResult } from '../../shared/asset-handoff'
import type { ConfirmedSleep } from '../session/main/core/activity/confirmed-sleep'
import { dataPath } from '@gugu/core/local/state/localData'

/**
 * @@@account-processes - An account's sessions run in a process of its own: the server entry's `desktop-account` command
 * (server-entry.ts), started here by the desktop window with Electron run as Node. Only the account the window shows has one
 * (account-process-host.ts stops the one before first); what is kept here by account orders its starts, stops and sign-outs.
 *
 * What is whose (design §15): the window owns `userData/account-sign-outs/<id>` (the account was signed out: its sign-in
 * is still to be removed), and hands the account process `userData/accounts/<id>` as its directory; it reads and writes
 * nothing in there but what it carries in before the start. The process keeps its own sign-in there, sealed by a key file
 * as a server's account does (electron-shim.ts @@@host-secret-key); the person's secrets are sealed by the window.
 *
 * The process's stdin is the window's control channel and stays open: the first line `{ account, directory, appearance }`,
 * then `{ op: 'grant', grant }` when the process asks for one, `{ op: 'appearance', appearance }` whenever what the
 * window is drawn in changes (foundation/window-appearance.ts), and `{ op, id }` for what the window asks of it (a voice
 * call, the computer's sleep and wake, what leaving the account needs), answered by id on its report channel; its end stops
 * the process. A sign-out is a process of its own once the account's has stopped: first line `{ account, directory, signOut: true }`, signed out when it exits 0. The
 * process reports on file descriptor 3: `needs-grant` when it has no sign-in of its own yet, then when it serves
 * (`ready`, with its socket) or that it cannot (`failed`), and `device` once its device row is known. It asks the window's
 * keychain with `{ event: 'keys', id, method, value }`, answered `{ op: 'keys', id, result }` or `{ op: 'keys', id, error }`.
 */

type AccountProcessLog = {
  info(message: string, detail?: Record<string, unknown>): void
  error(message: string, detail?: Record<string, unknown>): void
}

export type AccountProcessesDeps = {
  /** The desktop's userData directory. */
  userData: string
  /** The built main bundle's directory, holding server.js and server-boot.cjs. */
  distDir: string
  execPath: string
  /** The window's own app: the account process has no Electron app to ask, so it is told where its files are. */
  app: { path: string; version: string; packaged: boolean }
  log: AccountProcessLog
  /** Before an account's process starts: its directory made, under the root's lock, after the desktop's shared session
   * data was split per account (session-data-dir.ts `makeAccountDirectory`), and what of the machine's home is the
   * account's carried into its own (account-home-carry.ts), until the account is `left`; a sign-out needs only what is
   * there. The process starts once this is done; it never makes it. */
  makeDirectory: (accountId: string, left?: () => boolean) => void | Promise<void>
  /** What the window is drawn in now (`appearanceChanged` says it moved). */
  appearance: () => WindowAppearance
  /** What a running account's process asks of the window's keychain (window-keys-host.ts). */
  keys: (method: unknown, value: unknown) => Promise<string>
  env?: NodeJS.ProcessEnv
  spawn?: typeof coreSpawn
  readyTimeoutMs?: number
  /** How long a process may take to stop (or a sign-out to finish) before it is killed. */
  stopTimeoutMs?: number
  /** A process reported its device row (`device(accountId)` has it from now on). */
  deviceReported?: (accountId: string) => void
  /** A process that served ended by itself: nobody stopped it. */
  exited?: (accountId: string) => void
  /** A sanitized summary of an error in the account's process, as it sent it. */
  errorSummary?: (accountId: string, summary: unknown, area: unknown) => void
}

/** The window stopped the process (a stop, a sign-out, quitting) before it said whether it serves: no start failure. */
export class AccountProcessStoppedError extends Error {
  override readonly name = 'AccountProcessStoppedError'
}

type RunningAccount = { accountId: string; pid: number; socket: string; startedMs: number }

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

/** What the window asks of a serving process, and what it answers: the report of the same event and id. */
const QUESTIONS = ['voice-call', 'device-slept', 'host-resumed', 'busy-sessions', 'stop-terminals', 'asset-handoff'] as const
type Question = (typeof QUESTIONS)[number]
type Answer = { delivered?: unknown; sessions?: unknown; running?: unknown; error?: unknown; handoff?: unknown }
/**
 * A started account process. `device`: its device row once it reported it (design §12: the row's only writer), null
 * until then. Stopping, no grant goes to it, and its start no longer comes up.
 */
type Entry = Proc & {
  ready: Promise<RunningAccount>
  device: string | null
  /** What was asked of it (`ask`), by id, until it answers on its report channel. */
  asked: Map<string, PromiseWithResolvers<Answer>>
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
type EndIntent = { kind: 'end'; done: Promise<void>; settled: boolean }

export function checkedAccountId(accountId: string): string {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(accountId)) throw new Error(`not an account id: ${accountId}`)
  return accountId
}

/** The account's directory, handed to its process as its own: its session directory (shared/session-layout.ts). */
export const accountDirectory = sessionDataDirFor

/**
 * The window's record that the account was signed out, holding that sign-out's generation; it goes once the account's
 * sign-in is removed (clearSignIn).
 */
function signedOutRecord(userData: string, accountId: string): string {
  return signOutRecordBeside(accountDirectory(userData, accountId))
}

const noop = (): void => undefined

/** A start gets this long to report that it serves (`readyTimeoutMs`), and then its device row (account-process-host.ts). */
export const ACCOUNT_READY_TIMEOUT_MS = 60_000

/** A stop (or sign-out) gets this long before the process is killed: quitting, inside the app's quit phase. */
export const ACCOUNT_STOP_TIMEOUT_MS = DEFAULT_RUNTIME_STOP_TIMEOUT_MS - 1_000

/** A call's lease is renewed every few seconds and runs out after 15 (agent-voice-call): a slower answer is no use. */
const VOICE_CALL_ANSWER_MS = 5_000
/** A computer just woken is busy: its processes get this long to take what happened. */
const NOTICE_ANSWER_MS = 30_000
/** The person has pressed a button and waits to hear what is running. */
const BUSY_ANSWER_MS = 10_000

export function createAccountProcesses(deps: AccountProcessesDeps) {
  const spawn = deps.spawn ?? coreSpawn
  const entries = new Map<string, Proc>()
  const intents = new Map<string, RunIntent | EndIntent>()
  const stopTimeoutMs = deps.stopTimeoutMs ?? ACCOUNT_STOP_TIMEOUT_MS
  // Quitting (stopAll): final, nothing starts any more.
  let quitting = false

  const serverHome = () => dataPath(deps.userData, 'account-processes')

  /** The account's process, its first line written; `ended` settles once, however it ends. Its directory is made. */
  function spawnAccount(accountId: string, first: object, held = false): { child: ChildProcess; ended: Promise<Ended>; logFile: string } {
    const logFile = dataPath(deps.userData, 'logs', `account-process-${accountId}.log`)
    mkdirSync(path.dirname(logFile), { recursive: true })
    const logFd = openSync(logFile, 'a', 0o600)
    let child: ChildProcess
    try {
      child = spawn(deps.execPath, [
        '--require', path.join(deps.distDir, 'server-boot.cjs'), path.join(deps.distDir, 'server.js'), 'desktop-account',
      ], {
        env: {
          ...(deps.env ?? process.env), ELECTRON_RUN_AS_NODE: '1', GUGU_SERVER_HOME: serverHome(),
          // Its own home is in its directory (applyAccountEnv); its harnesses stay in the window's (config-root.ts @@@agent-homes-shared).
          GUGU_MACHINE_HOME: resolveGuguHome(deps.env),
          GUGU_TASK_HOST_APP_PATH: deps.app.path, GUGU_TASK_HOST_VERSION: deps.app.version, GUGU_TASK_HOST_PACKAGED: deps.app.packaged ? '1' : '0',
          // Closing the account holds its work back: this process serves its data and runs none of it (main.ts ACCOUNT_HELD).
          GUGU_ACCOUNT_HELD: held ? '1' : '0',
        },
        stdio: ['pipe', logFd, logFd, 'pipe'],
      })
    } finally {
      // The child has its own copy: the window keeps none.
      closeSync(logFd)
    }
    const ended = new Promise<Ended>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      // Also said of a process that runs and could not be killed: that one has not ended.
      child.on('error', (error) => {
        if (child.pid === undefined) resolve({ spawnError: error })
        else deps.log.error('account process could not be killed', { accountId, pid: child.pid, error: error.message })
      })
    })
    void ended.then((outcome) => deps.log.info('account process ended', { accountId, pid: child.pid, ...('spawnError' in outcome ? { spawnError: outcome.spawnError.message } : outcome) }))
    child.stdin!.on('error', noop)
    child.stdin!.write(`${JSON.stringify({ account: accountId, directory: accountDirectory(deps.userData, accountId), ...first })}\n`)
    return { child, ended, logFile }
  }

  /** Waits for `ended` within `ms`, killing the child if it outstays: again every `ms` until it has ended. */
  async function endWithin(accountId: string, child: ChildProcess, ended: Promise<Ended>, ms: number, why: string): Promise<{ outcome: Ended; killed: boolean }> {
    const outcome = await Promise.race([ended, delay(ms).then(() => null)])
    if (outcome) return { outcome, killed: false }
    deps.log.error(`account process ${why}; killing it`, { accountId, pid: child.pid })
    child.kill('SIGKILL')
    const again = setInterval(() => child.kill('SIGKILL'), ms)
    again.unref()
    return { outcome: await ended.finally(() => clearInterval(again)), killed: true }
  }

  /**
   * Starts the account's process. `mint`: the sign-in grant it gets if it asks for one, bound to the sign-in this run is
   * for (the caller's), never whoever is signed in to the window by the time it asks. `over`: it did not come up, or
   * ended by itself (not stopped): its run is to be ended.
   */
  function start(accountId: string, mint: MintGrant, over: () => void, held: boolean): Entry {
    const t0 = Date.now()
    const { child, ended, logFile } = spawnAccount(accountId, { appearance: deps.appearance() }, held)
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
    const timer = setTimeout(() => fail(new Error(`no report within ${deps.readyTimeoutMs ?? ACCOUNT_READY_TIMEOUT_MS} ms`)), deps.readyTimeoutMs ?? ACCOUNT_READY_TIMEOUT_MS)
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
    // Never logged: these lines carry secrets. A process being stopped (its account left) is refused.
    const answerKeys = async ({ id, method, value }: { id?: unknown; method?: unknown; value?: unknown }): Promise<void> => {
      let answer: object = {}
      try {
        if (!entry.stopping) answer = { result: await deps.keys(method, value) }
        if (entry.stopping) throw new AccountProcessStoppedError('Its account was left')
      } catch (error) {
        const name = error instanceof Error ? error.name : 'unknown'
        deps.log.error('an account process got no answer from the window\'s keys', { accountId, method: String(method).slice(0, 20), error: name })
        answer = { error: { name } }
      }
      await writeLine(child, { op: 'keys', id, ...answer }).catch(noop)
    }
    const reports = createJsonlReader({ input: child.stdio[3] as Readable })
    // A report is never logged as it came: it can carry a secret (`keys`).
    reports.on('line', (line: string) => {
      let report: Answer & { event?: unknown; socket?: unknown; deviceId?: unknown; id?: unknown; method?: unknown; value?: unknown; summary?: unknown; area?: unknown }
      try {
        report = JSON.parse(line) as typeof report
      } catch {
        return fail(new Error(`unreadable report of ${line.length} characters`))
      }
      if (report.event === 'device' && typeof report.deviceId === 'string') {
        if (entry.stopping) return
        entry.device = report.deviceId
        return deps.deviceReported?.(accountId)
      }
      if (QUESTIONS.includes(report.event as Question)) {
        if (typeof report.id !== 'string') return fail(new Error(`it answered ${String(report.event)} for no request`))
        entry.asked.get(report.id)?.resolve(report)
        return
      }
      if (report.event === 'keys') return void answerKeys(report)
      if (report.event === 'error-summary') return deps.errorSummary?.(accountId, report.summary, report.area)
      if (report.event === 'needs-grant') return void grant().catch((error: unknown) => fail(error instanceof Error ? error : new Error(String(error))))
      if (report.event === 'ready' && typeof report.socket === 'string') {
        if (entry.stopping || settled) return fail(new Error('it reported after it was stopped'))
        settled = true
        clearTimeout(timer)
        const running = { accountId, pid: child.pid ?? -1, socket: report.socket, startedMs: Date.now() - t0 }
        deps.log.info('account process ready', { accountId, pid: running.pid, startedMs: running.startedMs, granted })
        return ready.resolve(running)
      }
      fail(new Error(report.event === 'failed' ? `it cannot serve: ${String(report.error)}` : `unexpected report ${JSON.stringify(report.event)?.slice(0, 40)}`))
    })
    const entry: Entry = {
      child,
      ended,
      ready: ready.promise,
      device: null,
      asked: new Map(),
      stopping: false,
      stop() {
        entry.stopping = true
        entry.device = null
        fail(new Error('stopped'))
      },
    }
    void ended.then((outcome) => {
      reports.close()
      for (const asked of entry.asked.values()) asked.reject(new Error('The account process ended before it answered'))
      if (entries.get(accountId) === entry) entries.delete(accountId)
      entry.device = null
      const byItself = !entry.stopping, served = settled
      fail(new Error('spawnError' in outcome ? `it could not be started: ${outcome.spawnError.message}` : 'it exited before it served'))
      if (byItself) over()
      if (byItself && served) deps.exited?.(accountId)
    })
    return entry
  }

  /** Asks the serving process `op` on its control channel; fails when no answer comes within `ms`. */
  async function ask(entry: Entry, op: Question, ms: number, args: object = {}): Promise<Answer> {
    const id = randomBytes(8).toString('hex'), answer = Promise.withResolvers<Answer>()
    entry.asked.set(id, answer)
    const timer = setTimeout(() => answer.reject(new Error(`The account process did not answer ${op} within ${ms} ms`)), ms)
    timer.unref()
    try {
      await writeLine(entry.child, { ...args, op, id })
      return await answer.promise
    } finally {
      clearTimeout(timer)
      entry.asked.delete(id)
    }
  }

  /** The process of the account's latest run, once it serves. */
  async function serving(accountId: string): Promise<Entry> {
    const run = liveRun(accountId)
    if (!run) throw new Error(`No process of ${accountId} runs`)
    await run.ready
    const entry = run.entry
    if (!entry || entry.stopping) throw new Error(`The process of ${accountId} is stopping`)
    return entry
  }

  /** As `serving`, null when none runs or its start fails: a process that never served started nothing. */
  const servingIfAny = (accountId: string): Promise<Entry | null> => liveRun(accountId) ? serving(accountId).catch(() => null) : Promise.resolve(null)

  /**
   * Tells the account's process what happened to the computer, once it serves if it is still coming up. One that did not
   * take it is logged: nothing waits for this.
   */
  function tell(accountId: string, op: 'device-slept' | 'host-resumed', args: object = {}): void {
    const entry = liveRun(accountId)?.entry
    if (!entry || entry.stopping) return
    // One that never serves ran no sessions.
    entry.ready.then(async () => {
      const { error } = await ask(entry, op, NOTICE_ANSWER_MS, args)
      if (error !== undefined) throw new Error(String(error))
    }, noop).catch((error: unknown) => {
      if (!entry.stopping && entries.get(accountId) === entry) deps.log.error(`the account process did not take ${op}`, { accountId, error: String(error) })
    })
  }

  /** Closes the process's control channel, which stops it; killed if it outstays. Done once it has ended. */
  async function stopEntry(accountId: string, entry: Proc): Promise<void> {
    entry.stop()
    if (!entry.child.stdin!.writableEnded) entry.child.stdin!.end()
    await endWithin(accountId, entry.child, entry.ended, stopTimeoutMs, 'did not stop when its control channel closed')
    if (entries.get(accountId) === entry) entries.delete(accountId)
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
    await deps.makeDirectory(accountId)
    if (quitting) throw new AccountProcessStoppedError(`The app is quitting: the sign-out of ${accountId} is done at its next start`)
    const { child, ended, logFile } = spawnAccount(accountId, { signOut: true, generation })
    const signOut: Proc = { child, ended, stopping: false, stop() { signOut.stopping = true } }
    entries.set(accountId, signOut)
    const { outcome, killed } = await endWithin(accountId, child, ended, stopTimeoutMs, 'did not finish its sign-out')
    if (entries.get(accountId) === signOut) entries.delete(accountId)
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

  /** The account's latest run, while its process is to come, coming or running: one that is over has been ended; none once quitting. */
  function liveRun(accountId: string): RunIntent | null {
    if (quitting) return null
    const last = intents.get(accountId)
    return last?.kind === 'run' ? last : null
  }

  /**
   * The process of the account's latest run: started when there is none, once the account's latest end is done and, if
   * the window's record says it was signed out, its sign-in removed (clearSignIn) — one that cannot be removed fails the
   * run, which never runs on the old sign-in. Every caller after the same run gets that run's process. Quitting, nothing
   * starts.
   */
  function ensure(accountId: string, mint: MintGrant, held = false): Promise<RunningAccount> {
    if (quitting) return Promise.reject(new AccountProcessStoppedError(`The app is quitting: the account process of ${accountId} is not started`))
    const live = liveRun(accountId)
    if (live) return live.ready
    const last = intents.get(accountId)
    const after = last?.kind === 'end' && !last.settled ? last.done.catch(noop) : null
    const intent = { kind: 'run', entry: null, cancelled: false } as unknown as RunIntent
    const stopped = () => new AccountProcessStoppedError(`The account process of ${accountId} was stopped before it started`)
    // Its process did not come up, or ended by itself: the run ends as any other, and a later one starts afresh.
    const over = (): void => {
      if (intents.get(accountId) === intent) end(accountId, false).catch(noop)
    }
    intent.spawned = (async () => {
      if (after) await after
      // A sign-out the window recorded and did not finish: done first, or this run fails (never runs on the old sign-in).
      await clearSignIn(accountId)
      if (intent.cancelled) throw stopped()
      await Promise.resolve(deps.makeDirectory(accountId, () => intent.cancelled)).catch((error: unknown) => { throw intent.cancelled ? stopped() : error })
      if (intent.cancelled) throw stopped()
      const entry = start(accountId, mint, over, held)
      entries.set(accountId, entry)
      intent.entry = entry
      return entry
    })()
    intent.ready = intent.spawned.then((entry) => entry.ready)
    intents.set(accountId, intent)
    intent.spawned.catch(() => {
      // Not started at all (cancelled, its sign-in not removed): nothing of it is left for a later run.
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
  function end(accountId: string, signOut: boolean): Promise<void> {
    const last = intents.get(accountId)
    let before: Promise<void> = last?.kind === 'end' && !last.settled ? last.done.catch(noop) : Promise.resolve()
    let entry: Entry | null = null
    if (last?.kind === 'run' && last.entry) {
      entry = last.entry
      entry.stop()
    } else if (last?.kind === 'run') {
      last.cancelled = true
      before = last.spawned.then(noop, noop)
    }
    const intent = { kind: 'end', settled: false } as EndIntent
    intent.done = before.then(async () => {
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
      return liveRun(accountId)?.ready ?? null
    },

    /** The device row the account's latest run's process reported: null until it has, and once it is stopped or ended. */
    device(accountId: string): string | null {
      return liveRun(accountId)?.entry?.device ?? null
    },

    /** A voice call of one of the account's sessions, told to the session where it runs: whether the session took it, or `replaced` by another call. */
    async announceVoiceCall(accountId: string, call: VoiceCallAnnouncement): Promise<boolean | 'replaced'> {
      const { delivered, error } = await ask(await serving(accountId), 'voice-call', VOICE_CALL_ANSWER_MS, call)
      if (typeof delivered !== 'boolean' && delivered !== 'replaced') throw new Error(`The account process did not take the voice call: ${String(error)}`)
      return delivered
    },

    /** The account process reads and sends its own records. Only a status may cross the control pipe. */
    async handoff(request: Contribution): Promise<ContributionResult> {
      const entry = await serving(request.accountId)
      if (entry.device !== request.deviceId) return 'stale'
      const { handoff } = await ask(entry, 'asset-handoff', 60_000, { request })
      switch (handoff) {
        case 'done': case 'empty': case 'sensitive': case 'too_large': case 'stale': return handoff
        default: return 'failed'
      }
    },

    /** The account's working sessions, which its process's end would interrupt. One that does not serve runs none. */
    async busySessions(accountId: string): Promise<string[]> {
      const entry = await servingIfAny(accountId)
      if (!entry) return []
      const { sessions, error } = await ask(entry, 'busy-sessions', BUSY_ANSWER_MS)
      if (!Array.isArray(sessions)) throw new Error(`The account process could not count its sessions: ${String(error)}`)
      return sessions as string[]
    },

    /** Before the account is left: its Claude terminals, which would outlive its process, stop. The name of one that would not, or null. */
    async stopTerminals(accountId: string): Promise<string | null> {
      const entry = await servingIfAny(accountId)
      if (!entry) return null
      const { running, error } = await ask(entry, 'stop-terminals', NOTICE_ANSWER_MS)
      if (error !== undefined) throw new Error(`The account process could not stop its terminals: ${String(error)}`)
      return typeof running === 'string' ? running : null
    },

    /** The computer was asleep: the account's process records it in its own activity, and stops counting it as idle. */
    deviceSlept: (accountId: string, sleep: ConfirmedSleep): void => tell(accountId, 'device-slept', sleep),

    /** The computer woke up: the account's process catches up on what it missed. */
    hostResumed: (accountId: string): void => tell(accountId, 'host-resumed'),

    /** The window is drawn differently: the account's running process is told. One yet to start reads it in its first line. */
    appearanceChanged(accountId: string): void {
      const entry = liveRun(accountId)?.entry
      if (!entry || entry.stopping) return
      writeLine(entry.child, { op: 'appearance', appearance: deps.appearance() }).catch((error: unknown) => {
        // Ended meanwhile: its next start reads it.
        if (!entry.stopping && entries.get(accountId) === entry) deps.log.error('the window\'s appearance did not reach the account process', { accountId, error: String(error) })
      })
    },

    /** Stops the account's process; its sign-in and data stay for its next start. */
    stop: (accountId: string): Promise<void> => end(accountId, false),

    /**
     * Ends the account's tmux server, with whatever still runs in its terminals: it outlives the account's process on
     * purpose, so only closing the account (and removing the device, desktop-server-boot.ts) ends it.
     */
    async endTerminals(accountId: string): Promise<void> {
      const env = { ...(deps.env ?? process.env), GUGU_SERVER_HOME: serverHome() }
      applyAccountEnv(accountId, env, accountDirectory(deps.userData, accountId))
      await killAccountTmuxServer(env)
    },

    /**
     * Signs the account out: first recorded in the window's own record (the decision) — a record that cannot be written
     * throws here, before anything else happens, and the account is not signed out — then its process stops and its
     * sign-in is removed (clearSignIn). Until that is done — failed, or stopped by quitting — the record stays, and the
     * account's next run removes its sign-in first.
     */
    signOut(accountId: string): Promise<void> {
      const record = signedOutRecord(deps.userData, accountId)
      mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 })
      writeFileSync(record, randomBytes(16).toString('hex'), { mode: 0o600 })
      return end(accountId, true)
    },

    /**
     * Quitting, final: nothing starts any more, and what still runs — the account's process, or a sign-out under way —
     * stops (killed if it outstays the stop timeout). A stopped sign-out keeps its record for the next start.
     */
    async stopAll(): Promise<void> {
      quitting = true
      for (const intent of intents.values()) if (intent.kind === 'run' && !intent.entry) intent.cancelled = true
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
  if (!stdin.writable) return Promise.reject(new Error(`The account process's control channel is closed: ${String((line as { op?: unknown }).op)} was not sent`))
  return new Promise((resolve, reject) => stdin.write(`${JSON.stringify(line)}\n`, (error) => (error ? reject(error) : resolve())))
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref())
}
