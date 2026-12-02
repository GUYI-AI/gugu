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
