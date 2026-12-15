import { app, safeStorage } from 'electron'
import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from '../lib/logger'
import { cloudMintGrant } from '../server/ssh-install/system'
import { createAccountProcesses, type AccountProcesses } from './account-processes'

/**
 * The window's side of the account processes, behind GUGU_ACCOUNT_PROCESS_MODE=1 while they are being built: follows
 * the person signed in to the window. A new account starts (or reuses) its process, the one before keeps running; a
 * sign-out signs that account out in its own process, which then stops; quitting stops them all.
 */
export function accountProcessModeOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUGU_ACCOUNT_PROCESS_MODE === '1' && env.GUGU_SERVER_MODE !== '1'
}

export function createAccountProcessHost(processes: AccountProcesses, accountId: () => string | null) {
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
        // A process that cannot start is logged by ensure (account process failed to start); the next change goes on.
        if (next !== null) await processes.ensure(next).then(() => undefined, () => undefined)
      })
      return queue
    },
    stopAll: () => processes.stopAll(),
  }
}

/** The window's account process host: null unless GUGU_ACCOUNT_PROCESS_MODE=1. */
export function createDesktopAccountProcessHost(options: {
  accountId: () => string | null
  getAuth: () => Promise<RuntimeAuth | null>
}): ReturnType<typeof createAccountProcessHost> | null {
  if (!accountProcessModeOn()) return null
  const log = createLogger('account-process')
  return createAccountProcessHost(createAccountProcesses({
    userData: app.getPath('userData'),
    distDir: __dirname,
    execPath: process.execPath,
    seal: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (sealed) => safeStorage.decryptString(sealed),
    },
    mintGrant: cloudMintGrant(options.getAuth),
    log: { info: (message, detail) => log.info(detail ?? {}, message), error: (message, detail) => log.error(detail ?? {}, message) },
  }), options.accountId)
}
