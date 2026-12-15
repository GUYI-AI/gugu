import { app, dialog, safeStorage, type BaseWindow } from 'electron'
import type { HostCatalog } from '../../shared/host-localization'
import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import { createAccountProcesses, KeychainUnavailableError, type AccountProcesses } from './account-processes'
import { accountProcessModeOn } from '../../shared/account-process-mode'

/**
 * The window's side of the account processes (shared/account-process-mode.ts): follows the person signed in to the window. A new account
 * starts (or reuses) its process, the one before keeps running; a sign-out signs that account out in its own process,
 * which then stops; quitting stops them all.
 */
export function createAccountProcessHost(
  processes: AccountProcesses,
  accountId: () => string | null,
  failed: (accountId: string, error: unknown) => void,
) {
  let current: string | null = null
  let queue = Promise.resolve()
  return {
    /** Called on every change of the window's sign-in (renewals included). */
    accountChanged(): Promise<void> {
      const next = accountId()
      queue = queue.then(async () => {
        if (next === current) return
        const previous = current
        current = next
        if (next === null && previous !== null) await processes.signOut(previous)
        // A process that cannot start is logged by ensure and shown to the person (`failed`); the next change goes on.
        if (next !== null) await processes.ensure(next).then(() => undefined, (error: unknown) => failed(next, error))
      })
      return queue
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
