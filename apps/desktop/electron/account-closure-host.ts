import { app, type BrowserWindow } from 'electron'
import { dirname, join, sep } from 'path'
import { resolveGuguHome, type DeviceRuntimeHost } from '@gugu/core'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { createLogger, currentLogFile, switchLogFileForOwner } from './lib/logger'
import { closureV2Auth } from './account-closure/v2-auth'
import type { createDesktopClosureV2Service } from './account-closure/v2-service'
import { ClosureFailure } from './account-closure/receipts'
import type { createDesktopClosureService } from './account-closure/service'
import type { PushedRuntimeAuth } from './runtime-auth-provider'
import type { createProjectionDeviceRuntime } from './projection-device-runtime'
import type { createNativeFileHost } from './nativeFileHost'
import type { registerErrorSummaryConsent } from './error-summary-consent-host'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DesktopClosureService = ReturnType<typeof createDesktopClosureService>
type DesktopClosureV2Service = ReturnType<typeof createDesktopClosureV2Service>

interface ClosureHostContext {
  loadEmdashBridge: () => EmdashBridgeModule | null
  pushedHumanAuth: () => PushedRuntimeAuth
  humanAuthUserId: () => string | null
  sessionLifeBooted: () => boolean
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  bootedSessionLife: () => ReturnType<EmdashBridgeModule['sessionLife']>
  humanAuthRevision: () => number
  setHumanAuthRevision: (revision: number) => void
}

export interface DesktopClosureHostDeps extends ClosureHostContext {
  serverMode: boolean
  desktopClosureBootReady: () => boolean
  desktopClosureService: () => DesktopClosureService | undefined
  setDesktopClosureService: (service: DesktopClosureService) => DesktopClosureService
  setPushedHumanAuth: (auth: PushedRuntimeAuth) => void
  errorSummaryConsent: () => ReturnType<typeof registerErrorSummaryConsent>
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  nativeFiles: ReturnType<typeof createNativeFileHost>
  onHumanAuthSessionChanged: () => void
}

const profileBinding = () => JSON.stringify([app.getPath('userData'), resolveGuguHome(process.env)])

export function getDesktopClosureHost({
  serverMode, desktopClosureBootReady, loadEmdashBridge, desktopClosureService, setDesktopClosureService,
  pushedHumanAuth, setPushedHumanAuth, humanAuthUserId, sessionLifeBooted, deviceRuntimeHost, bootedSessionLife,
  humanAuthRevision, setHumanAuthRevision, errorSummaryConsent, projectionDeviceRuntime, nativeFiles,
  onHumanAuthSessionChanged,
}: DesktopClosureHostDeps): DesktopClosureService {
  if (serverMode || !desktopClosureBootReady()) throw new ClosureFailure('closure_storage_unavailable')
  const bridge = loadEmdashBridge()
  if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
  return desktopClosureService() ?? setDesktopClosureService(bridge.createDesktopAccountClosureHost({
    profileBinding: profileBinding(),
    // Undefined means the window has yet to report identity. Null means it confirmed sign-out.
    currentOwner: async () => pushedHumanAuth() === undefined ? undefined : humanAuthUserId(),
    async stopOwner(ownerId) {
      if (!sessionLifeBooted()) throw new ClosureFailure('closure_not_prepared')
      const host = deviceRuntimeHost()
      if (host && !host.quiesceOwnerForClosure) throw new ClosureFailure('closure_not_prepared')
      await Promise.all([bootedSessionLife().stopOwnerForClosure(ownerId), host?.quiesceOwnerForClosure?.(ownerId)])
    },
    async detachMainLog(ownerId) {
      const before = currentLogFile()
      const path = switchLogFileForOwner(null)
      const suffix = join('users', ownerId, 'gugu-main.log')
      if (path?.endsWith(sep + suffix)) throw new ClosureFailure('closure_storage_unavailable')
      // This path came from the native logger, never from renderer arguments.
      return before?.endsWith(sep + suffix) ? [dirname(dirname(before))] : []
    },
    async clearAuthMirror(ownerId) {
      const owner = humanAuthUserId()
      if (owner !== null && owner !== ownerId) throw new ClosureFailure('wrong_local_owner')
      setPushedHumanAuth(null)
      setHumanAuthRevision(humanAuthRevision() + 1)
      errorSummaryConsent().identityChanged()
      projectionDeviceRuntime.invalidate()
      await nativeFiles.ownerChanged(null)
      onHumanAuthSessionChanged()
    },
  }))
}

export interface DesktopClosureV2HostDeps extends ClosureHostContext {
  desktopClosureReady: { promise: Promise<void> }
  desktopClosureHost: () => DesktopClosureService
  localDeviceId: () => Promise<string | null>
}

export function createDesktopClosureV2Host(readDeps: () => DesktopClosureV2HostDeps): () => Promise<DesktopClosureV2Service> {
  let service: DesktopClosureV2Service | undefined
  async function getHost({
    desktopClosureReady, loadEmdashBridge, desktopClosureHost, pushedHumanAuth, localDeviceId, sessionLifeBooted,
    bootedSessionLife, humanAuthUserId, humanAuthRevision, setHumanAuthRevision, deviceRuntimeHost,
  }: DesktopClosureV2HostDeps): Promise<DesktopClosureV2Service> {
    await desktopClosureReady.promise
    const bridge = loadEmdashBridge()
    if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
    return service ??= bridge.createDesktopAccountClosureV2Host({
      profileBinding: profileBinding(),
      local: desktopClosureHost(),
      auth: async () => closureV2Auth(pushedHumanAuth()),
      deviceId: async () => { const id = await localDeviceId(); if (!id) throw new ClosureFailure('closure_not_prepared'); return id },
      async resumeOwner(ownerId) {
        if (!sessionLifeBooted()) throw new ClosureFailure('closure_not_prepared')
        await bootedSessionLife().signIn(ownerId, async () => desktopClosureHost().underAuth(async () => {
          if (humanAuthUserId() !== ownerId || await desktopClosureHost().isPaused(ownerId)) throw new ClosureFailure('wrong_local_owner')
          // Invalidate Auth permits which drained before this newly explicit start.
          // Later permits must queue their own lifecycle drain behind this start.
          setHumanAuthRevision(humanAuthRevision() + 1)
        }))
        deviceRuntimeHost()?.notifyAuthChanged()
      },
      baseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(),
    })
  }
  return () => getHost(readDeps())
}

export function createAccountClosureV2Recovery({ serverMode, bootReady, authStateKnown, desktopClosureV2Host, mainWindow }: {
  serverMode: boolean
  bootReady: () => boolean
  authStateKnown: () => boolean
  desktopClosureV2Host: () => Promise<DesktopClosureV2Service>
  mainWindow: () => BrowserWindow | null
}): () => void {
  let recoveryRunning = false
  return () => {
    // No new operation, policy admission, resend or confirm on startup/Auth loss.
    // A signed-in B discovers only B. Unknown native identity waits for its push.
    if (serverMode || !bootReady() || !authStateKnown() || recoveryRunning) return
    recoveryRunning = true
    void (async () => {
      const host = await desktopClosureV2Host(), pending = await host.discover()
      if (pending && pending.phase !== 'local-complete') {
        await host.recover(pending.handle)
        const window = mainWindow()
        if (window && !window.isDestroyed()) window.webContents.send('account-closure:v2-changed')
      }
    })().catch(() => {
      // Protected original intent remains available to explicit recovery. Do not
      // log request bodies, tokens, underlying transport errors or result JSON.
      createLogger('account-closure').warn('Original account closure recovery remains pending')
    }).finally(() => { recoveryRunning = false })
  }
}

export function createDesktopSessionAdmission({ serverMode, accountId, bootReady, desktopClosureHost }: {
  serverMode: boolean
  accountId: () => string | null
  bootReady: () => boolean
  desktopClosureHost: () => Pick<DesktopClosureService, 'isPaused'>
}): NonNullable<Parameters<EmdashBridgeModule['setSessionAdmissionPreparation']>[0]> {
  return async (_sessionId, text) => {
    if (!serverMode) {
      const owner = accountId()
      if (!owner || !bootReady() || await desktopClosureHost().isPaused(owner)) throw new ClosureFailure('closure_not_prepared')
    }
    return { text, accepted: async () => {} }
  }
}

export function createDesktopClosureAuthMutation({ serverMode, ready, desktopClosureHost }: {
  serverMode: boolean
  ready: () => Promise<void>
  desktopClosureHost: () => Pick<DesktopClosureService, 'underAuth' | 'requireAuthWrite'>
}) {
  return async <T>(nextOwner: string | null, operation: () => Promise<T>): Promise<T> => {
    if (serverMode) return operation()
    await ready()
    const closure = desktopClosureHost()
    return closure.underAuth(async () => {
      if (nextOwner) await closure.requireAuthWrite(nextOwner)
      return operation()
    })
  }
}
