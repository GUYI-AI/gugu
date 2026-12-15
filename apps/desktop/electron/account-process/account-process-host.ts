import { app, dialog, safeStorage, type BaseWindow } from 'electron'
import type { HostCatalog } from '../../shared/host-localization'
import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import type { MintGrant } from '../server/ssh-install/runner'
import { AccountProcessStoppedError, createAccountProcesses, KeychainUnavailableError, type AccountProcesses } from './account-processes'
import { accountProcessModeOn } from '../../shared/account-process-mode'

/**
 * The window's side of the account processes (shared/account-process-mode.ts): follows the person signed in to the
 * window. A new account starts (or reuses) its process, the one before keeps running; before the window's sign-in is
 * cleared, that account signs out (`leave`); quitting stops them all. The window's device id is the one the account's
 * process reports.
 */
export function createAccountProcessHost(
  processes: AccountProcesses,
  accountId: () => string | null,
  /** Where a run of `account` gets its sign-in grant: the window's sign-in as it is when that run is asked for. */
  mintFor: (account: string) => MintGrant,
  failed: (accountId: string, error: unknown) => void,
) {
  let current: string | null = null
  // Counts the sign-in changes: a read started under one is void once another happened, even back to the same account.
  let generation = 0
  const follow = (next: string | null): void => {
    current = next
    generation += 1
  }
  const host = {
    /**
     * Before the window's sign-in is cleared (the auth change's leave step, runtime-auth-provider.ts): the signed-in
     * account signs out — its process stops, then a sign-out process removes its sign-in (account-processes.ts) — and the
     * clear waits for it. A sign-out that fails fails the clear: the window stays signed in, so its account runs again.
     * Switching to another account leaves the one before running.
     */
    async leave(nextUserId: string | null): Promise<void> {
      const previous = current
      if (previous === null || nextUserId !== null) return
      follow(null)
      try {
        await processes.signOut(previous)
      } catch (error) {
        void host.accountChanged()
        throw error
      }
    },
    /**
     * Called on every change of the window's sign-in (renewals included), at once: a new account's process starts (one
     * stopped by a later change before it served is that change, not a failure); a start that fails is shown to the
     * person (`failed`) and holds up nothing.
     */
    accountChanged(): Promise<void> {
      const next = accountId()
      if (next === current) return Promise.resolve()
      follow(next)
      if (next === null) return Promise.resolve()
      return processes.ensure(next, mintFor(next)).then(() => undefined, (error: unknown) => {
        if (!(error instanceof AccountProcessStoppedError)) failed(next, error)
      })
    },
    /**
     * This computer's device under the signed-in account, as its account process registered and reported it: null when
     * signed out (or `owner` is another account), when no process of it runs, or when it ended; waits while it is coming
     * up, and answers null when the sign-in changed meanwhile.
     */
    async deviceId(owner?: string): Promise<string | null> {
      const account = current
      const asked = generation
      if (account === null || (owner !== undefined && owner !== account)) return null
      const device = processes.device(account)
      if (!device) return null
      const deviceId = await device.catch(() => null)
      // The sign-in changed while this account's process was coming up (A → B, or A → B → A): the answer is no longer it.
      return generation === asked ? deviceId : null
    },
    stopAll: () => processes.stopAll(),
  }
  return host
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
  getAuth: () => Promise<RuntimeAuth | null>
  window: () => BaseWindow | null
  copy: () => HostCatalog['accountProcess']
}): ReturnType<typeof createAccountProcessHost> | null {
  if (!accountProcessModeOn()) return null
  const log = createLogger('account-process')
  return createAccountProcessHost(createAccountProcesses({
    userData: app.getPath('userData'),
    distDir: __dirname,
    execPath: process.execPath,
    seal: {
      // As the app's own secrets (encrypted-app-secrets-store.ts): Linux's plain-text backend is no keychain.
      available: () => safeStorage.isEncryptionAvailable()
        && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (sealed) => safeStorage.decryptString(sealed),
    },
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
  }), options.accountId, (account) => cloudMintGrant(signInOf(account, options.getAuth)), (_accountId, error) => showAccountProcessFailure(error, { window: options.window, copy: options.copy, dialog }))
}
