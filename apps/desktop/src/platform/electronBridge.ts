import { throughIpc } from '@gugu/core/shared/ipcError'

type ElectronApi = NonNullable<Window['electronAPI']>

/** The desktop preload's `electronAPI`, through the error envelope; undefined outside Electron. Product code reads it here only. */
export function electronBridge(): ElectronApi | undefined {
  // eslint-disable-next-line no-restricted-syntax -- the one read of the raw bridge (@@@ipc-error).
  const api = typeof window === 'undefined' ? undefined : window.electronAPI
  return api ? throughIpc(api) : undefined
}

/** The preload's settings-only password bridge, through the same envelope; undefined where it is not exposed. */
export function passwordVaultBridge(): Window['passwordVaultBeta'] {
  // eslint-disable-next-line no-restricted-syntax -- the one read of the raw bridge (@@@ipc-error).
  const vault = typeof window === 'undefined' ? undefined : window.passwordVaultBeta
  return vault ? throughIpc(vault) : undefined
}
