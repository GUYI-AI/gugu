import type { RuntimeAuth } from '@gugu/core'
import { createLogger } from './lib/logger'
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

interface DesktopHumanAuthChangeDeps {
  readPushedAuth: () => PushedRuntimeAuth
  resolveRendererAccount: () => void
  resumeAccountClosure: () => void
  wakeQuestions: () => unknown
  externalImport: { ownerChanged(): void } | null
  resumeDeclaredUploads: () => void
  projectionDeviceRuntime: { invalidate(): void }
  readSessionBridge: () => { setSessionNameOwner(owner: string | null): Promise<void> } | null
  accountId: () => string | null
  adoptCloudSessionNames: () => Promise<void> | undefined
  nativeFiles: { ownerChanged(owner: string | null): Promise<void> }
  refreshElectronSupabaseAuth: () => Promise<void>
  readDeviceRuntimeHost: () => { notifyAuthChanged(): void } | null
  readTunnelMachines: () => { accountChanged(): void } | null
  readDeviceProjectsPublisher: () => { notify(): void } | null
  localDeviceId: () => unknown
  handOffWechatIfAny: () => unknown
  refreshPlatformCredentials: () => void
}

export function createDesktopHumanAuthChangeHandler(deps: DesktopHumanAuthChangeDeps) {
  const { accountId, projectionDeviceRuntime, nativeFiles } = deps
  return function onHumanAuthSessionChanged(): void {
    if (deps.readPushedAuth() !== undefined) deps.resolveRendererAccount()
    deps.resumeAccountClosure()
    void deps.wakeQuestions()
    deps.externalImport?.ownerChanged()
    deps.resumeDeclaredUploads()
    projectionDeviceRuntime.invalidate()
    void deps.readSessionBridge()?.setSessionNameOwner(accountId())
      .then(() => deps.adoptCloudSessionNames())
      .catch(error => createLogger('sessionpage/names').error({ error: String(error) }, 'Task name owner change failed'))
    void nativeFiles.ownerChanged(accountId())
      .catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed'))
    void deps.refreshElectronSupabaseAuth().catch((error: unknown) => {
      createLogger('device-runtime/auth').warn({ error: String(error) }, 'Realtime account auth update failed')
    })
    deps.readDeviceRuntimeHost()?.notifyAuthChanged()
    deps.readTunnelMachines()?.accountChanged()
    deps.readDeviceProjectsPublisher()?.notify()
    // Refresh the local device on sign-in and sign-out so its window re-reads the device table.
    void deps.localDeviceId()
    void deps.handOffWechatIfAny()
    deps.refreshPlatformCredentials()
  }
}
