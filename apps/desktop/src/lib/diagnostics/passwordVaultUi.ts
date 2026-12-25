import type { PasswordVaultHost } from '@gugu/core/shared/passwordBetaProtocol'
import { replicaAccount } from '../replica'

declare global { interface Window { passwordVaultHost?: PasswordVaultHost } }

/**
 * The renderer's entry installs it once (main.tsx), before anything reads the vault: `window.passwordVaultBeta`, the one
 * vault every surface asks, says with each command which account this page shows — the replica's account, the rule its
 * reads are scoped by. The window answers only while it shows the same one, so a page that already shows another
 * account (it reloaded into it before the window heard) never gets the vault of the one before.
 */
export function installPasswordVaultUi(): void {
  const host = window.passwordVaultHost
  if (!host) return
  window.passwordVaultBeta = { invoke: command => host.invoke(replicaAccount().id, command), subscribe: listener => host.subscribe(listener) }
}
