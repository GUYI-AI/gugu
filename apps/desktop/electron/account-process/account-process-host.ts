import { app, dialog, safeStorage, type BaseWindow } from 'electron'
import type { HostCatalog } from '../../shared/host-localization'
import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import { AccountProcessStoppedError, createAccountProcesses, KeychainUnavailableError, type AccountProcesses } from './account-processes'
import { accountProcessModeOn } from '../../shared/account-process-mode'

/**
 * The window's side of the account processes (shared/account-process-mode.ts): follows the person signed in to the window. A new account
 * starts (or reuses) its process, the one before keeps running; a sign-out stops that account's process, then signs it
 * out in a process of its own; quitting stops them all. The window's device id is the one the account's process reports.
 */
export function createAccountProcessHost(
  processes: AccountProcesses,
  accountId: () => string | null,
  failed: (accountId: string, error: unknown) => void,
) {
  let current: string | null = null
  // Counts the sign-in changes: a read started under one is void once another happened, even back to the same account.
  let generation = 0
  return {
    /**
     * Called on every change of the window's sign-in (renewals included). Acts at once, never behind an earlier change:
     * the account that left is signed out right away (its process stops, then a sign-out process of its own removes the
     * sign-in: account-processes.ts), the new one starts. A start or a sign-out that fails is shown to the person (`failed`) and holds up nothing.
     */
    accountChanged(): Promise<void> {
      const next = accountId()
      if (next === current) return Promise.resolve()
      const previous = current
      current = next
      generation += 1
      const work: Promise<unknown>[] = []
      if (next === null && previous !== null) work.push(processes.signOut(previous).catch((error: unknown) => failed(previous, error)))
      // Stopped by a later change before it served: that is the change, not a failure to show.
      if (next !== null) work.push(processes.ensure(next).catch((error: unknown) => error instanceof AccountProcessStoppedError || failed(next, error)))
      return Promise.all(work).then(() => undefined)
    },
    /**
     * This computer's device under the signed-in account, as its account process registered it: null when signed out
     * (or `owner` is another account), when no process of it runs, or when it could not serve; waits while it is starting,
     * and answers null when the sign-in changed meanwhile.
     */
    async deviceId(owner?: string): Promise<string | null> {
      const account = current
      const asked = generation
      if (account === null || (owner !== undefined && owner !== account)) return null
      const ready = processes.ready(account)
      if (!ready) return null
      const deviceId = await ready.then((running) => running.deviceId, () => null)
      // The sign-in changed while this account's process was coming up (A → B, or A → B → A): the answer is no longer it.
      return generation === asked ? deviceId : null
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
    mintGrant: cloudMintGrant(options.getAuth),
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
  }), options.accountId, (_accountId, error) => showAccountProcessFailure(error, { window: options.window, copy: options.copy, dialog }))
}
