import type { RuntimeAuth } from '@gugu/core'
import type { PushedRuntimeAuth } from './runtime-auth-provider'

interface DesktopAuthSessionPortsDeps {
  readPushedAuth: () => PushedRuntimeAuth
  writePushedAuth: (auth: PushedRuntimeAuth) => void
  readRevision: () => number
  writeRevision: (revision: number) => void
  errorSummaryConsent: { identityChanged: () => void }
  projectionDeviceRuntime: { invalidate: () => void }
  teamPaymentCheckout: { identityChanged: (auth: RuntimeAuth | null) => void }
}

export function createDesktopAuthSessionPorts(deps: DesktopAuthSessionPortsDeps) {
  return {
    set(auth: PushedRuntimeAuth): void {
      deps.writePushedAuth(auth)
      deps.writeRevision(deps.readRevision() + 1)
      deps.errorSummaryConsent.identityChanged()
    },
    revoke(): void {
      deps.projectionDeviceRuntime.invalidate()
      const auth = deps.readPushedAuth()
      deps.teamPaymentCheckout.identityChanged(auth && typeof auth === 'object' ? auth : null)
    },
  }
}

interface IdentityMigrationLifecycle {
  pauseForIdentityMigration(owner: string): Promise<void>
  resumeAfterIdentityMigration(owner: string): Promise<void>
}

export function createDesktopIdentityPausePorts(readLifecycle: () => IdentityMigrationLifecycle | null) {
  return {
    async pause(owner: string): Promise<void> {
      const lifecycle = readLifecycle()
      if (lifecycle) await lifecycle.pauseForIdentityMigration(owner)
    },
    async resume(owner: string): Promise<void> {
      const lifecycle = readLifecycle()
      if (lifecycle) await lifecycle.resumeAfterIdentityMigration(owner)
    },
  }
}
