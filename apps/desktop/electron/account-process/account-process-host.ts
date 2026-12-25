import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, dialog, safeStorage, type BaseWindow } from 'electron'
import type { HostCatalog } from '../../shared/host-localization'
import { resolveGuguHome, type RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import type { MintGrant } from '../server/ssh-install/runner'
import { ACCOUNT_READY_TIMEOUT_MS, AccountProcessStoppedError, accountDirectory, checkedAccountId, createAccountProcesses, type AccountProcesses } from './account-processes'
import { accountProcessModeOn, type AccountProcessHome } from '../../shared/account-process-mode'
import { makeAccountDirectory, readDevicePreferencesDelta } from '../sessionpage/host-api/session-data'
import { carryMachineHome } from './account-home-carry'
import type { WindowAppearance } from '../foundation/window-appearance'
import type { DeviceActionsCapability } from '@gugu/core/shared/deviceActions'

/**
 * How long after its end, or a start that failed, an account's process is started again: the n-th time in a row, the last
 * one for every time after. The offline first start is one such failure: it gets its sign-in grant once the network is back.
 */
const START_AGAIN_MS = [1_000, 5_000, 30_000]
/** A process that served this long and then ended starts the row afresh. */
const STEADY_MS = 60_000

/**
 * The window's side of the account processes (shared/account-process-mode.ts): follows the person signed in to the
 * window. A new account starts (or reuses) its process, the one before keeps running; when the window signs out, that
 * account signs out (`leave`); quitting stops them all. The window's device id is the one the account's process reported.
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
) {
  let current: string | null = null
  /** The account whose process serves now (its `ready` came), with its socket; null while none of the current one does. */
  let serving: { accountId: string; socket: string } | null = null
  /** The account whose process was asked for and is not home yet: not serving, or serving with no device row reported. */
  let comingUp: string | null = null
  let deviceDeadline: ReturnType<typeof setTimeout> | null = null
  const stopComingUp = () => {
    comingUp = null
    if (deviceDeadline) clearTimeout(deviceDeadline)
    deviceDeadline = null
  }
  /**
   * @@@account-process-again - Accounts whose process is to run, from their first start to their sign-out: how many times
   * in a row it ended or failed, whether the person was told (once per row), and the start to come. One that ended by
   * itself is started again whichever account is shown (its agents answer in the background too); one that failed to
   * start is tried again only while shown, as its grant comes from the window's sign-in. Until then it is still coming up:
   * what the page asked at its own start waits and is answered (told that it will not be home, the page asks no more and
   * stays empty once it is).
   */
  const running = new Map<string, { failures: number; told: boolean; servedAt: number; again: ReturnType<typeof setTimeout> | null }>()
  const forget = (account: string) => {
    clearTimeout(running.get(account)?.again ?? undefined)
    running.delete(account)
  }
  let published: AccountProcessHome | null = null
  const publish = () => {
    const deviceId = serving && serving.accountId === current ? processes.device(serving.accountId) : null
    if (deviceId) stopComingUp()
    const next = current === null ? null : { accountId: current, deviceId, down: !deviceId && comingUp !== current }
    if (next?.accountId === published?.accountId && next?.deviceId === published?.deviceId && next?.down === published?.down) return
    published = next
    homeChanged(next)
  }
  const startAgain = (account: string) => {
    const run = running.get(account)
    if (!run) return
    run.again = setTimeout(() => {
      run.again = null
      void start(account)
    }, startAgainMs[Math.min(run.failures, startAgainMs.length - 1)])
    run.again.unref()
    run.failures += 1
  }
  /** Starts the account's process and follows it until it serves or will not; settles either way. */
  const start = (account: string): Promise<void> => {
    const run = running.get(account) ?? { failures: 0, told: false, servedAt: 0, again: null }
    running.set(account, run)
    // Requests waiting for it are told at once when it will not be home: it was stopped, or ended before this saw it serve.
    const notComing = () => {
      if (comingUp !== account) return
      stopComingUp()
      publish()
    }
    return processes.ensure(account, mintFor(account)).then((process) => {
      run.servedAt = Date.now()
      run.told = false
      // Switched on while it came up (A → B, or A → B → A with a later run): that later change publishes its own.
      if (current !== account) return
      if (processes.ready(account) === null) return notComing()
      serving = { accountId: account, socket: process.socket }
      // It serves; its device row is reported apart (deviceReported). It gets the start's budget for it, no more.
      if (processes.device(account) === null) deviceDeadline = setTimeout(notComing, deviceWaitMs)
      publish()
    }, (error: unknown) => {
      if (error instanceof AccountProcessStoppedError || running.get(account) !== run) return notComing()
      if (!run.told) failed(account, error)
      run.told = true
      if (current === account) startAgain(account)
    })
  }
  return {
    /**
     * The window is signing out (the auth change's leave step, runtime-auth-provider.ts), and that is decided: the
     * signed-in account signs out — recorded first (a record that cannot be written fails the sign-out here, and the
     * window stays as it is), then its process stops and a sign-out process removes its sign-in (account-processes.ts).
     * That part holds up nothing: one that fails is shown to the person (`failed`) and done before the account runs
     * again; one stopped by quitting is no failure. Switching to another account leaves the one before running.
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
      forget(previous)
      current = null
      serving = null
      stopComingUp()
      publish()
      signingOut.catch((error: unknown) => {
        if (!(error instanceof AccountProcessStoppedError)) failed(previous, error)
      })
      return Promise.resolve()
    },
    /**
     * Called on every change of the window's sign-in (renewals included), at once: a new account's process starts (one
     * stopped by a later change before it served is that change, not a failure); a start that fails is shown to the
     * person (`failed`), is tried again (@@@account-process-again) and holds up nothing.
     */
    accountChanged(): Promise<void> {
      const next = accountId()
      if (next === current) return Promise.resolve()
      current = next
      serving = null
      stopComingUp()
      comingUp = next
      publish()
      if (next === null) return Promise.resolve()
      // A start of its own, now: not the one to come.
      forget(next)
      return start(next)
    },
    /**
     * Its process served and ended by itself (a crash): it is home no more, and is started again (@@@account-process-again).
     */
    exited(account: string): void {
      const run = running.get(account)
      if (!run) return
      if (Date.now() - run.servedAt >= STEADY_MS) run.failures = 0
      if (current === account) {
        serving = null
        stopComingUp()
        comingUp = account
        publish()
      }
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
    /** Its process reported its device row (`deviceReported`): the home is known once it also serves. */
    deviceReported: publish,
    /** The signed-in account's process as a machine: no device while it comes up, `down` once it will not; null when signed out. */
    home: (): AccountProcessHome | null => published,
    /**
     * The attach socket of the signed-in account's process when `deviceId` is its device: the window's link
     * to it. Null for any other device, and while it is not the home.
     */
    localSocket(deviceId: string): string | null {
      return published?.deviceId === deviceId && serving ? serving.socket : null
    },
    /** A voice call of a session of the account on screen, told to its process; false while signed out. */
    announceVoiceCall: (sessionId: string, active: boolean, callId: string, prompt?: string): Promise<boolean> =>
      current === null ? Promise.resolve(false) : processes.announceVoiceCall(current, { sessionId, active, callId, ...(prompt ? { prompt } : {}) }),
    /** What happened to the computer, told to every account's process (account-ready.ts AccountWindowCalls). */
    deviceSlept: processes.deviceSlept,
    hostResumed: processes.hostResumed,
    /** Something changed in the window, told to every account's process or to one (account-ready.ts WindowNotice). */
    windowChanged: processes.windowChanged,
    tellAccount: processes.tellAccount,
    /** A fresh sign-in for the window's page of `accountId`, from its process (page-sign-ins.ts, design §2). */
    pageSignIn: (accountId: string) => processes.pageSignIn(accountId),
    /** Which account's process `deviceId` is, the shown one or one in the background: null for any other device. */
    localAccount: (deviceId: string): string | null => processes.accountOfDevice(deviceId),
    /** What the window is drawn in changed: the accounts' processes are told. */
    appearanceChanged: () => processes.appearanceChanged(),
    stopAll: () => {
      for (const account of [...running.keys()]) forget(account)
      stopComingUp()
      return processes.stopAll()
    },
  }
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
  void dialogApi.showMessageBox(win, {
    type: 'error',
    message: text.title,
    detail: error instanceof Error ? error.message : String(error),
  }).catch(() => undefined)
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

// @@@sealed-key-carry - Earlier builds kept each account's key sealed by the system keychain in `account-keys/<id>.enc`
// and handed it to the process; the process now keeps its own key file beside its credentials (electron-shim.ts
// @@@host-secret-key). An account started by such a build has its key carried there once, so its stored sign-in still
// opens; the sealed copy and the sealed page sign-in (page-sign-ins.ts now keeps a plain one) go. The key file is whole or
// absent (renamed into place), so a carry cut short runs again. A sealed key that no longer opens (the keychain was reset)
// fails this account's start loudly, as it did before: the credentials it encrypted are gone with it.
export function carrySealedKey(userData: string, accountId: string): void {
  const sealed = path.join(userData, 'account-keys', `${checkedAccountId(accountId)}.enc`)
  if (!existsSync(sealed)) return
  const keyFile = path.join(accountDirectory(userData, accountId), 'task-host-secret.key')
  if (!existsSync(keyFile)) {
    writeFileSync(`${keyFile}.next`, Buffer.from(safeStorage.decryptString(readFileSync(sealed)), 'base64'), { mode: 0o600 })
    renameSync(`${keyFile}.next`, keyFile)
  }
  rmSync(path.join(userData, 'page-sign-ins', `${accountId}.enc`), { force: true })
  rmSync(sealed)
}

/** The window's account process host: null unless GUGU_ACCOUNT_PROCESS_MODE=1. */
export function createDesktopAccountProcessHost(options: {
  accountId: () => string | null
  /** An account process reported its device: the window announces it (local-device-identity.ts). */
  deviceReported: () => void
  getAuth: () => Promise<RuntimeAuth | null>
  window: () => BaseWindow | null
  copy: () => HostCatalog['accountProcess']
  homeChanged: (home: AccountProcessHome | null) => void
  /** An account's unread badge from its process (null once that process ended). */
  unreadReported: (accountId: string, count: number | null) => void
  /** An error summary from an account's process. */
  errorReported: (accountId: string, summary: unknown) => void
  /** What the window is drawn in now (foundation/window-appearance.ts). */
  appearance: () => WindowAppearance
  /** What this computer can do for device actions, as the window has it connected. */
  deviceActions: () => DeviceActionsCapability | null
}): ReturnType<typeof createAccountProcessHost> | null {
  if (!accountProcessModeOn()) return null
  const log = createLogger('account-process')
  const host = createAccountProcessHost(createAccountProcesses({
    userData: app.getPath('userData'),
    distDir: __dirname,
    execPath: process.execPath,
    app: { path: app.getAppPath(), version: app.getVersion(), packaged: app.isPackaged },
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
    firstNotice: () => ({ notice: 'deviceActions', capability: options.deviceActions() }),
    makeDirectory: async (accountId) => {
      // The window's device preferences adopt what the shared session database kept before the split moves it
      // (machine-record.ts @@@machine-record-account-process).
      readDevicePreferencesDelta()
      makeAccountDirectory(app.getPath('userData'), accountId)
      carrySealedKey(app.getPath('userData'), accountId)
      const carried = await carryMachineHome(resolveGuguHome(), path.join(accountDirectory(app.getPath('userData'), accountId), 'home'), accountId)
      if (carried) log.info({ accountId, ...carried }, 'carried the machine home into the account home')
    },
    deviceReported: () => {
      host.deviceReported()
      options.deviceReported()
    },
    unreadReported: options.unreadReported,
    errorReported: options.errorReported,
    appearance: options.appearance,
    exited: (account) => {
      log.info({ accountId: account }, 'account process ended by itself; starting it again')
      host.exited(account)
    },
  }), options.accountId, (account) => cloudMintGrant(signInOf(account, options.getAuth)), (_accountId, error) => showAccountProcessFailure(error, { window: options.window, copy: options.copy, dialog }), options.homeChanged)
  return host
}
