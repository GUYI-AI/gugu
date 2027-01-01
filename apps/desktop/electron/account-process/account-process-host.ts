import path from 'node:path'
import { app, dialog, ipcMain, safeStorage, type BaseWindow } from 'electron'
import { hostText, type HostCatalog } from '../../shared/host-localization'
import { resolveGuguHome, type RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import type { MintGrant } from '../server/ssh-install/runner'
import { ACCOUNT_READY_TIMEOUT_MS, AccountProcessStoppedError, accountDirectory, createAccountProcesses, type AccountProcesses } from './account-processes'
import { accountProcessModeOn, type AccountProcessHome } from '../../shared/account-process-mode'
import { makeAccountDirectory, readDevicePreferencesDelta } from '../sessionpage/host-api/session-data'
import { carryMachineHome } from './account-home-carry'
import { carryKeptFiles } from './kept-files-carry'
import { adoptAccountAgents } from '../sessionpage/host-api/managed-agents'
import { carryWindowData, endWindowTerminals, usedBefore } from './window-data-carry'
import type { WindowAppearance } from '../foundation/window-appearance'
import { answerWindowKeys } from './window-keys-host'
import { VOICE_CALL_LEASE_MS } from '../agent-voice-call/one-call'
import type { ConfirmedSleep } from '../session/main/core/activity/confirmed-sleep'
import type { Contribution, ContributionResult } from '../../shared/asset-handoff'

/**
 * How long after its end, or a start that failed, an account's process is started again: the n-th time in a row, the last
 * one for every time after. The offline first start is one such failure: it gets its sign-in grant once the network is back.
 */
const START_AGAIN_MS = [1_000, 5_000, 30_000]
/** A process stopped is killed after a few seconds: one that is still there after this long is told to the person who waits for it. */
const ENDING_TOLD_MS = 15_000
/** A person who waits this long for the account's data is told that it is being moved. */
const MOVING_TOLD_MS = 3_000
/** A process that served this long and then ended starts the row afresh. */
const STEADY_MS = 60_000

/**
 * The window's side of the account processes (shared/account-process-mode.ts): follows the person signed in to the
 * window. One account's process runs at a time: switching stops the one before, then starts the new one's; when the
 * window signs out, that account signs out (`leave`); quitting stops them all. The window's device id is the one the account's process reported.
 */
export function createAccountProcessHost(
  processes: AccountProcesses,
  accountId: () => string | null,
  /** Where a run of `account` gets its sign-in grant: the window's sign-in as it is when that run is asked for. */
  mintFor: (account: string) => MintGrant,
  failed: (accountId: string, error: unknown) => void,
  /**
   * The signed-in account's process as a machine, on every change: the account with no device while its process comes up,
   * then its device once it serves, or `down` once it will not; null when signed out.
   */
  homeChanged: (home: AccountProcessHome | null) => void = () => undefined,
  /** How long a process that serves gets to report its device row before nothing waits for it any more. */
  deviceWaitMs = ACCOUNT_READY_TIMEOUT_MS,
  startAgainMs: readonly number[] = START_AGAIN_MS,
  endingToldMs = ENDING_TOLD_MS,
  /** Whether closing the account holds its work back (account-closure/service.ts): asked at every start of its process. */
  paused?: (account: string) => Promise<boolean>,
) {
  let current: string | null = null
  /** The account whose process serves now (its `ready` came), with its socket; null while none of the current one does. */
  let serving: { accountId: string; socket: string } | null = null
  /** The account whose process was asked for and is not home yet: not serving, or serving with no device row reported. */
  let comingUp: string | null = null
  /** The processes of the accounts left, until they have ended (never rejects); null when there is none. */
  let ending: Promise<void> | null = null
  const endFirst = (end: Promise<unknown>) => {
    const all: Promise<void> = Promise.all([ending, end]).then(() => { if (ending === all) ending = null })
    ending = all
  }
  let endingTold: ReturnType<typeof setTimeout> | undefined
  /** Starts the account's process once those of the accounts left have ended, however long that takes; the person is told when it is long. */
  const startAfterEnding = async (account: string): Promise<void> => {
    clearTimeout(endingTold)
    if (ending) {
      const told = endingTold = setTimeout(() => { if (current === account) failed(account, new PreviousAccountRunningError()) }, endingToldMs)
      told.unref()
      await ending
      clearTimeout(told)
      if (current !== account) return
    }
    await start(account)
  }
  /** The voice calls of the account on screen: the session, and until when it goes on unless said again. */
  const calls = new Map<string, { sessionId: string; until: number }>()
  let deviceDeadline: ReturnType<typeof setTimeout> | null = null
  const stopComingUp = () => {
    comingUp = null
    if (deviceDeadline) clearTimeout(deviceDeadline)
    deviceDeadline = null
  }
  /**
   * @@@account-process-again - The current account's process, from its first start until the account is left: how many times
   * in a row it ended or failed, whether the person was told (once per row), and the start to come. One that ended by
   * itself or failed to start is started again. Until then it is still coming up:
   * what the page asked at its own start waits and is answered (told that it will not be home, the page asks no more and
   * stays empty once it is).
   */
  let run: { failures: number; told: boolean; servedAt: number; again: ReturnType<typeof setTimeout> | null; held?: boolean } | null = null
  const forget = () => {
    clearTimeout(run?.again ?? undefined)
    run = null
  }
  let published: AccountProcessHome | null = null
  let moving: string | null = null
  const publish = () => {
    const deviceId = serving && serving.accountId === current ? processes.device(serving.accountId) : null
    if (deviceId) stopComingUp()
    const next = current === null ? null : { accountId: current, deviceId, down: !deviceId && comingUp !== current, ...(moving === current ? { moving: true as const } : {}) }
    if (next?.accountId === published?.accountId && next?.deviceId === published?.deviceId && next?.down === published?.down && next?.moving === published?.moving) return
    published = next
    homeChanged(next)
  }
  const startAgain = (account: string) => {
    if (!run) return
    const mine = run
    mine.again = setTimeout(() => {
      mine.again = null
      void start(account)
    }, startAgainMs[Math.min(mine.failures, startAgainMs.length - 1)])
    mine.again.unref()
    mine.failures += 1
  }
  /** Starts the account's process and follows it until it serves or will not; settles either way. */
  const start = (account: string): Promise<void> => {
    const mine = run ??= { failures: 0, told: false, servedAt: 0, again: null }
    // Requests waiting for it are told at once when it will not be home: it was stopped, or ended before this saw it serve.
    const notComing = () => {
      if (comingUp !== account) return
      stopComingUp()
      publish()
    }
    const ensure = (held: boolean) => {
      mine.held = held
      return processes.ensure(account, mintFor(account), held)
    }
    // Null: left or stopped while the closure's record was read.
    const asked = !paused ? ensure(false) : paused(account).then((held) => run === mine ? ensure(held) : null)
    return asked.then((process) => {
      if (!process) return notComing()
      mine.servedAt = Date.now()
      mine.told = false
      // Switched on while it came up (A → B, or A → B → A with a later run): that later change publishes its own.
      if (current !== account) return
      if (processes.ready(account) === null) return notComing()
      serving = { accountId: account, socket: process.socket }
      // It serves; its device row is reported apart (deviceReported). It gets the start's budget for it, no more.
      if (processes.device(account) === null) deviceDeadline = setTimeout(notComing, deviceWaitMs)
      publish()
    }, (error: unknown) => {
      if (error instanceof AccountProcessStoppedError || run !== mine) return notComing()
      if (!mine.told) failed(account, error)
      mine.told = true
      startAgain(account)
    })
  }
  return {
    /**
     * The window is signing out (the auth change's leave step, runtime-auth-provider.ts), and that is decided: the
     * signed-in account signs out — recorded first (a record that cannot be written fails the sign-out here, and the
     * window stays as it is), then its process stops and a sign-out process removes its sign-in (account-processes.ts).
     * That part holds up nothing: one that fails is shown to the person (`failed`) and done before the account runs
     * again; one stopped by quitting is no failure. Switching to another account signs none out (`accountChanged`).
     */
    leave(nextUserId: string | null): Promise<void> {
      const previous = current
      if (previous === null || nextUserId !== null) return Promise.resolve()
      let signingOut: Promise<void>
      try {
        signingOut = processes.signOut(previous)
      } catch (error) {
        return Promise.reject(error)
      }
      forget()
      current = null
      serving = null
      calls.clear()
      stopComingUp()
      publish()
      endFirst(signingOut.catch((error: unknown) => {
        if (!(error instanceof AccountProcessStoppedError)) failed(previous, error)
      }))
      return Promise.resolve()
    },
    /**
     * Called on every change of the window's sign-in (renewals included), at once: a new account's process starts (one
     * stopped by a later change before it served is that change, not a failure); a start that fails is shown to the
     * person (`failed`), is tried again (@@@account-process-again) and holds up nothing. The account before is stopped
     * first and has ended when the new one starts (`startAfterEnding`): they share this computer's harnesses and their sign-ins.
     */
    accountChanged(): Promise<void> {
      const next = accountId()
      if (next === current) return Promise.resolve()
      const previous = current
      current = next
      serving = null
      stopComingUp()
      comingUp = next
      publish()
      if (previous !== null) {
        forget()
        calls.clear()
        endFirst(processes.stop(previous))
      }
      if (next === null) return Promise.resolve()
      // A start of its own, now: not the one to come.
      forget()
      return startAfterEnding(next)
    },
    /**
     * Its process served and ended by itself (a crash): it is home no more, and is started again (@@@account-process-again).
     */
    exited(account: string): void {
      if (!run || current !== account) return
      if (Date.now() - run.servedAt >= STEADY_MS) run.failures = 0
      serving = null
      stopComingUp()
      comingUp = account
      publish()
      startAgain(account)
    },
    /**
     * This computer's device under the signed-in account, as its account process reported it — null until it has, when
     * signed out (or `owner` is another account), and when no process of it runs. Never waits: readers wait for the
     * device's announcement (local-device-identity.ts), made when a process reports it (`deviceReported`).
     */
    deviceId(owner?: string): Promise<string | null> {
      if (current === null || (owner !== undefined && owner !== current)) return Promise.resolve(null)
      return Promise.resolve(processes.device(current))
    },
    /** Brings the account's data into its folder (`work`): usually over at once, and a person who waits longer is told what for. */
    async movingData(account: string, work: () => Promise<void>): Promise<void> {
      const say = (now: string | null) => { moving = now; publish() }
      const told = setTimeout(() => say(account), MOVING_TOLD_MS)
      try { await work() } finally {
        clearTimeout(told)
        if (moving === account) say(null)
      }
    },
    /** Its process reported its device row (`deviceReported`): the home is known once it also serves. */
    deviceReported: publish,
    /** The signed-in account's process as a machine: no device while it comes up, `down` once it will not; null when signed out. */
    home: (): AccountProcessHome | null => published,
    /**
     * The signed-in account and the attach socket of its process when `deviceId` is its device: the window's link to it.
     * Null for any other device, and while it is not the home.
     */
    localAccount(deviceId: string): { accountId: string; socket: string } | null {
      return published?.deviceId === deviceId ? serving : null
    },
    /** A voice call of a session of the account on screen, told to its process; false while signed out. */
    async announceVoiceCall(sessionId: string, active: boolean, callId: string, prompt?: string): Promise<boolean | 'replaced'> {
      if (current === null) return false
      if (active) calls.set(callId, { sessionId, until: Date.now() + VOICE_CALL_LEASE_MS })
      else calls.delete(callId)
      const taken = await processes.announceVoiceCall(current, { sessionId, active, callId, ...(prompt ? { prompt } : {}) })
      // One call at a time: a call that is taken ended the others, which report no end of their own.
      if (taken === 'replaced') calls.delete(callId)
      else if (active && taken) for (const id of calls.keys()) if (id !== callId) calls.delete(id)
      return taken
    },
    async handoff(request: Contribution): Promise<ContributionResult> {
      if (current !== request.accountId || processes.device(current) !== request.deviceId) return 'stale'
      return processes.handoff(request)
    },
    /** The sessions leaving the account on screen (or quitting) would interrupt: the working ones, and one on a call. */
    async busySessions(): Promise<string[]> {
      if (current === null) return []
      const onCall = [...calls.values()].filter((call) => call.until > Date.now()).map((call) => call.sessionId)
      return [...new Set([...await processes.busySessions(current), ...onCall])]
    },
    /** Before the account on screen is left: the name of a session whose Claude terminal could not be stopped, or null. */
    stopTerminals: (): Promise<string | null> => current === null ? Promise.resolve(null) : processes.stopTerminals(current),
    /** What happened to the computer, told to the account's process (account-ready.ts AccountWindowCalls). */
    deviceSlept: (sleep: ConfirmedSleep): void => { if (current !== null) processes.deviceSlept(current, sleep) },
    hostResumed: (): void => { if (current !== null) processes.hostResumed(current) },
    /** What the window is drawn in changed: the account's process is told. */
    appearanceChanged: () => { if (current !== null) processes.appearanceChanged(current) },
    /**
     * Closing the account (account-closure-host.ts): its process ends, with its sessions and device runtime, and then the
     * tmux server its terminals are in, which outlives the process. One started while the closure holds it (`paused`, as
     * after a restart of the app) serves the account's data to the window and runs none of its work.
     */
    async stopAccount(accountId: string): Promise<void> {
      if (current === accountId) {
        const running = await processes.stopTerminals(accountId)
        if (running !== null) throw new Error(`Claude in ${running} would not stop`)
        forget()
        serving = null
        calls.clear()
        stopComingUp()
        publish()
      }
      await processes.stop(accountId)
      await processes.endTerminals(accountId)
    },
    /** A closure was cancelled: the account on screen works again, if `stopAccount` had stopped it or it was started held. */
    restartAccount(accountId: string): void {
      if (current !== accountId || run?.held === false) return
      if (run) {
        forget()
        serving = null
        calls.clear()
        stopComingUp()
        endFirst(processes.stop(accountId))
      }
      comingUp = accountId
      publish()
      void startAfterEnding(accountId)
    },
    /** The account was closed: it signs out here, on screen or not. */
    signOutAccount(accountId: string): Promise<void> {
      return current === accountId ? this.leave(null) : processes.signOut(accountId)
    },
    stopAll: () => {
      forget()
      stopComingUp()
      return processes.stopAll()
    },
  }
}

/** The process of the account left has not ended yet: the next one's starts when it has. */
export class PreviousAccountRunningError extends Error {
  override readonly name = 'PreviousAccountRunningError'
  constructor() { super('The process of the account before has not ended yet') }
}

/**
 * Why the account cannot run, on the window: a sheet, never a synchronous modal (sessionpage/fatal-boot.ts says why).
 * Without a window the log line (account process failed to start) is all there is.
 */
export function showAccountProcessFailure(
  error: unknown,
  { window, copy, dialog: dialogApi }: {
    window: () => BaseWindow | null
    copy: () => HostCatalog['accountProcess']
    dialog: Pick<typeof dialog, 'showMessageBox'>
  },
): void {
  const win = window()
  if (!win || win.isDestroyed()) return
  const text = copy()
  void dialogApi.showMessageBox(win, error instanceof PreviousAccountRunningError
    ? { type: 'warning', message: text.previousRunning.title, detail: text.previousRunning.detail }
    : { type: 'error', message: text.title, detail: error instanceof Error ? error.message : String(error) }).catch(() => undefined)
}

/**
 * The sign-in a run's grant is minted from, taken when the run is asked for: it is this account's even if the window
 * signs in as another before the process asks for its grant (cold start A → B), and never another account's.
 */
export function signInOf(account: string, getAuth: () => Promise<RuntimeAuth | null>): () => Promise<RuntimeAuth | null> {
  const auth = getAuth()
  return async () => {
    const signedIn = await auth
    if (signedIn && signedIn.userId !== account) throw new Error(`The sign-in this account process was started for is not ${account}'s`)
    return signedIn
  }
}

/** The window's account process host: null in every process but the window. */
export function createDesktopAccountProcessHost(options: {
  accountId: () => string | null
  /** An account process reported its device: the window announces it (local-device-identity.ts). */
  deviceReported: () => void
  getAuth: () => Promise<RuntimeAuth | null>
  window: () => BaseWindow | null
  copy: () => HostCatalog['accountProcess']
  homeChanged: (home: AccountProcessHome | null) => void
  /** What the window is drawn in now (foundation/window-appearance.ts). */
  appearance: () => WindowAppearance
  paused: (accountId: string) => Promise<boolean>
}): ReturnType<typeof createAccountProcessHost> | null {
  if (!accountProcessModeOn()) return null
  const log = createLogger('account-process')
  let reportedOlderSessions = false
  const host = createAccountProcessHost(createAccountProcesses({
    userData: app.getPath('userData'),
    distDir: __dirname,
    execPath: process.execPath,
    app: { path: app.getAppPath(), version: app.getVersion(), packaged: app.isPackaged },
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
    makeDirectory: (accountId, left) => host.movingData(accountId, async () => {
      // The window's device preferences adopt what the shared session database kept before the split moves it
      // (machine-record.ts @@@machine-record-account-process).
      readDevicePreferencesDelta()
      makeAccountDirectory(app.getPath('userData'), accountId, (root, acknowledge) => {
        // A failing start retries. Show the same recovery information only once in this window.
        if (reportedOlderSessions) return
        const win = options.window()
        if (!win || win.isDestroyed()) return
        reportedOlderSessions = true
        const text = options.copy().olderSessions
        void dialog.showMessageBox(win, {
          type: 'warning', message: text.title, detail: hostText(text.detail, { root }),
        }).then(acknowledge).catch(error => log.warn({ error: String(error) }, 'could not show or record the older session notice'))
      })
      const windowData = app.getPath('userData'), accountData = accountDirectory(windowData, accountId), machineHome = resolveGuguHome()
      const ended = left && await endWindowTerminals(accountData).catch((error: unknown) => log.warn({ accountId, error: String(error) }, 'could not end the terminals the window had started'))
      if (ended) log.info({ accountId, ended }, 'ended the terminals the window had started')
      const carried = await carryMachineHome(machineHome, path.join(accountData, 'home'), accountId, () => usedBefore(windowData, machineHome, accountId), left)
      if (carried) log.info({ accountId, ...carried }, 'carried the machine home into the account home')
      const adopted = await adoptAccountAgents(path.join(accountData, 'home'), (message, detail) => log.warn({ accountId, ...detail }, message))
      if (adopted.length) log.info({ accountId, adopted }, 'moved the account’s agents into the computer’s folder')
      if (!left) return
      const kept = await carryKeptFiles(machineHome, path.join(accountData, 'home'), accountId, detail => log.warn({ accountId, ...detail }, 'could not move a kept file into the account home'), left)
        .catch((error: unknown) => log.error({ accountId, error: String(error) }, 'could not move the kept files into the account home'))
      if (kept && (kept.moved || kept.left)) log.info({ accountId, ...kept }, 'moved kept files into the account home')
      // The account starts without what this could not bring.
      const brought = await carryWindowData({ windowData, accountData, machineHome, accountId, stopped: left, warn: (message, detail) => log.warn({ accountId, ...detail }, message) })
        .catch((error: unknown) => log.error({ accountId, error: String(error) }, 'could not bring what the window kept'))
      if (brought) log.info({ accountId, ...brought }, 'brought what the window kept into the account')
    }),
    deviceReported: () => {
      host.deviceReported()
      options.deviceReported()
    },
    appearance: options.appearance,
    keys: answerWindowKeys(safeStorage),
    errorSummary: (account, summary, area) => { ipcMain.emit('error-summary:from-account', account, summary, area) },
    exited: (account) => {
      log.info({ accountId: account }, 'account process ended by itself; starting it again')
      host.exited(account)
    },
  }), options.accountId, (account) => cloudMintGrant(signInOf(account, options.getAuth)), (_accountId, error) => showAccountProcessFailure(error, { window: options.window, copy: options.copy, dialog }), options.homeChanged,
  undefined, undefined, undefined, options.paused)
  return host
}
