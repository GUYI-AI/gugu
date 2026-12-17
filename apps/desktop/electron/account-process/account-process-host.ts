import { app, dialog, safeStorage, type BaseWindow } from 'electron'
import type { HostCatalog } from '../../shared/host-localization'
import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import type { MintGrant } from '../server/ssh-install/runner'
import { AccountProcessStoppedError, createAccountProcesses, KeychainUnavailableError, type AccountProcesses } from './account-processes'
import { accountProcessModeOn, type AccountProcessHome } from '../../shared/account-process-mode'
import { makeAccountDirectory } from '../sessionpage/host-api/session-data'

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
   * then its device once it serves; null when signed out and when its start failed.
   */
  homeChanged: (home: AccountProcessHome | null) => void = () => undefined,
) {
  let current: string | null = null
  /** The account whose process serves now (its `ready` came), with its socket; null while none of the current one does. */
  let serving: { accountId: string; socket: string } | null = null
  /** The account whose process was asked for and has neither served nor failed yet. */
  let comingUp: string | null = null
  let published: AccountProcessHome | null = null
  const publish = () => {
    const deviceId = serving && serving.accountId === current ? processes.device(serving.accountId) : null
    const next = current === null ? null
      : deviceId ? { accountId: current, deviceId }
      : comingUp === current || serving?.accountId === current ? { accountId: current, deviceId: null }
      : null
    if (next?.accountId === published?.accountId && next?.deviceId === published?.deviceId) return
    published = next
    homeChanged(next)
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
      current = null
      serving = null
      comingUp = null
      publish()
      signingOut.catch((error: unknown) => {
        if (!(error instanceof AccountProcessStoppedError)) failed(previous, error)
      })
      return Promise.resolve()
    },
    /**
     * Called on every change of the window's sign-in (renewals included), at once: a new account's process starts (one
     * stopped by a later change before it served is that change, not a failure); a start that fails is shown to the
     * person (`failed`) and holds up nothing.
     */
    accountChanged(): Promise<void> {
      const next = accountId()
      if (next === current) return Promise.resolve()
      current = next
      serving = null
      comingUp = next
      publish()
      if (next === null) return Promise.resolve()
      return processes.ensure(next, mintFor(next)).then((running) => {
        // Switched on while it came up (A → B, or A → B → A with a later run): that later change publishes its own.
        if (current !== next || processes.ready(next) === null) return
        serving = { accountId: next, socket: running.socket }
        comingUp = null
        publish()
      }, (error: unknown) => {
        // Requests waiting for it are told now: it is not coming up.
        if (comingUp === next) {
          comingUp = null
          publish()
        }
        if (!(error instanceof AccountProcessStoppedError)) failed(next, error)
      })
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
    /** The signed-in account's process as a machine: no device while it comes up; null when signed out or its start failed. */
    home: (): AccountProcessHome | null => published,
    /**
     * The attach socket of the signed-in account's process when `deviceId` is its device: the window's link
     * to it. Null for any other device, and while it is not the home.
     */
    localSocket(deviceId: string): string | null {
      return published?.deviceId === deviceId && serving ? serving.socket : null
    },
    stopAll: () => processes.stopAll(),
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
    detail: error instanceof KeychainUnavailableError ? text.keychainUnavailable : error instanceof Error ? error.message : String(error),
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

/** The window's account process host: null unless GUGU_ACCOUNT_PROCESS_MODE=1. */
export function createDesktopAccountProcessHost(options: {
  accountId: () => string | null
  /** An account process reported its device: the window announces it (local-device-identity.ts). */
  deviceReported: () => void
  getAuth: () => Promise<RuntimeAuth | null>
  window: () => BaseWindow | null
  copy: () => HostCatalog['accountProcess']
  homeChanged: (home: AccountProcessHome | null) => void
}): ReturnType<typeof createAccountProcessHost> | null {
  if (!accountProcessModeOn()) return null
  const log = createLogger('account-process')
  const host = createAccountProcessHost(createAccountProcesses({
    userData: app.getPath('userData'),
    distDir: __dirname,
    execPath: process.execPath,
    app: { path: app.getAppPath(), version: app.getVersion(), packaged: app.isPackaged },
    seal: {
      // As the app's own secrets (encrypted-app-secrets-store.ts): Linux's plain-text backend is no keychain.
      available: () => safeStorage.isEncryptionAvailable()
        && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (sealed) => safeStorage.decryptString(sealed),
    },
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
    makeDirectory: (accountId) => { makeAccountDirectory(app.getPath('userData'), accountId) },
    deviceReported: () => {
      host.deviceReported()
      options.deviceReported()
    },
  }), options.accountId, (account) => cloudMintGrant(signInOf(account, options.getAuth)), (_accountId, error) => showAccountProcessFailure(error, { window: options.window, copy: options.copy, dialog }), options.homeChanged)
  return host
}
