import type { RuntimeAuthProvider } from '@gugu/core'
import type { BrowserWindow } from 'electron'

/** What the desktop window process asks of an edition, once, at startup. */
export interface WindowEdition {
  register(host: WindowHost): {
    /**
     * Who this computer is signed in as, each time it learns: once from what it has kept (offline, the token may be
     * expired), then as the sign-in changes. Null: signed out.
     */
    identityChanged(auth: object | null): void
  }
}

export interface WindowHost {
  auth: RuntimeAuthProvider['getAuth']
  getWindow: () => BrowserWindow | null
}
