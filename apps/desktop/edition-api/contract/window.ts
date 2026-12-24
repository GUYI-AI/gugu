import type { RuntimeAuthProvider } from '@gugu/core'
import type { BrowserWindow } from 'electron'

/** What the desktop window process asks of an edition, once, at startup. */
export interface WindowEdition {
  register(host: WindowHost): { identityChanged(auth: object | null): void }
}

export interface WindowHost {
  auth: RuntimeAuthProvider['getAuth']
  getWindow: () => BrowserWindow | null
}
