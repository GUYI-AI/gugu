// The account-closure hosts, split out of main.ts: the v1 host over this desktop's local account data, the v2 host
// that runs on top of it, and the recovery of a pending v2 closure after boot or an Auth change. main.ts keeps
// the two cached service bindings; recovery is created once and reads boot and account state when invoked.
// Both v1 and v2 stay live here, unchanged.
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

/** What desktopClosureHost reads and writes in main.ts. The lets stay declared there, so every other reader sees them as before. */
export interface DesktopClosureHostDeps {
  /** main.ts `SERVER_MODE`. */
  serverMode: boolean
  /** main.ts `let desktopClosureBootReady`: set once the session page backend has booted. */
  desktopClosureBootReady: () => boolean
  loadEmdashBridge: () => EmdashBridgeModule | null
  /** main.ts `let desktopClosureService`: the cached host, read on every call after the guards, as before. */
  desktopClosureService: () => DesktopClosureService | undefined
  /** Stores the new host in main.ts's let and returns it: `a ??= b` is `a ?? (a = b)`. */
  setDesktopClosureService: (service: DesktopClosureService) => DesktopClosureService
  /** main.ts `let pushedHumanAuth`: undefined until the window has pushed who is signed in. */
  pushedHumanAuth: () => PushedRuntimeAuth
  /** Written by clearAuthMirror. */
  setPushedHumanAuth: (auth: PushedRuntimeAuth) => void
  humanAuthUserId: () => string | null
  /** main.ts `let sessionLifeBooted`. */
  sessionLifeBooted: () => boolean
  /** main.ts `let deviceRuntimeHost`. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  bootedSessionLife: () => ReturnType<EmdashBridgeModule['sessionLife']>
  /** main.ts `let humanAuthRevision`: bumped by clearAuthMirror. */
  humanAuthRevision: () => number
  setHumanAuthRevision: (revision: number) => void
  /** main.ts `const errorSummaryConsent`, declared after desktopClosureHost: read when clearAuthMirror runs. */
  errorSummaryConsent: () => ReturnType<typeof registerErrorSummaryConsent>
  /** main.ts `const projectionDeviceRuntime`. */
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  /** main.ts `const nativeFiles`. */
  nativeFiles: ReturnType<typeof createNativeFileHost>
  onHumanAuthSessionChanged: () => void
}

/** The body of main.ts's desktopClosureHost: the v1 host, built on first use and cached in main.ts's let. */
export function getDesktopClosureHost(deps: DesktopClosureHostDeps): DesktopClosureService {
  const {
    serverMode, desktopClosureBootReady, loadEmdashBridge, desktopClosureService, setDesktopClosureService,
    pushedHumanAuth, setPushedHumanAuth, humanAuthUserId, sessionLifeBooted, deviceRuntimeHost, bootedSessionLife,
    humanAuthRevision, setHumanAuthRevision, errorSummaryConsent, projectionDeviceRuntime, nativeFiles,
    onHumanAuthSessionChanged,
  } = deps
  if (serverMode || !desktopClosureBootReady()) throw new ClosureFailure('closure_storage_unavailable')
  const bridge = loadEmdashBridge()
  if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
  return desktopClosureService() ?? setDesktopClosureService(bridge.createDesktopAccountClosureHost({
    profileBinding: JSON.stringify([app.getPath('userData'), resolveGuguHome(process.env)]),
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

/** What desktopClosureV2Host reads and writes in main.ts. */
export interface DesktopClosureV2HostDeps {
  /** main.ts `const desktopClosureReady`: resolved once the session page backend has booted. */
  desktopClosureReady: { promise: Promise<void> }
  loadEmdashBridge: () => EmdashBridgeModule | null
  /** main.ts `let desktopClosureV2Service`: the cached host, read after the bridge is loaded, as before. */
  desktopClosureV2Service: () => DesktopClosureV2Service | undefined
  /** Stores the new host in main.ts's let and returns it: `a ??= b` is `a ?? (a = b)`. */
  setDesktopClosureV2Service: (service: DesktopClosureV2Service) => DesktopClosureV2Service
  /** main.ts's desktopClosureHost wrapper. */
  desktopClosureHost: () => DesktopClosureService
  /** main.ts `let pushedHumanAuth`: read each time the host asks for Auth. */
  pushedHumanAuth: () => PushedRuntimeAuth
  /** main.ts `const localDeviceId`. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `let sessionLifeBooted`. */
  sessionLifeBooted: () => boolean
  bootedSessionLife: () => ReturnType<EmdashBridgeModule['sessionLife']>
  humanAuthUserId: () => string | null
  /** main.ts `let humanAuthRevision`: bumped inside resumeOwner. */
  humanAuthRevision: () => number
  setHumanAuthRevision: (revision: number) => void
  /** main.ts `let deviceRuntimeHost`. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
}

/** The body of main.ts's desktopClosureV2Host: waits for the boot, then the v2 host, built on first use and cached in main.ts's let. */
export async function getDesktopClosureV2Host(deps: DesktopClosureV2HostDeps): Promise<DesktopClosureV2Service> {
  const {
    desktopClosureReady, loadEmdashBridge, desktopClosureV2Service, setDesktopClosureV2Service, desktopClosureHost,
    pushedHumanAuth, localDeviceId, sessionLifeBooted, bootedSessionLife, humanAuthUserId, humanAuthRevision,
    setHumanAuthRevision, deviceRuntimeHost,
  } = deps
  await desktopClosureReady.promise
  const bridge = loadEmdashBridge()
  if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
  return desktopClosureV2Service() ?? setDesktopClosureV2Service(bridge.createDesktopAccountClosureV2Host({
    profileBinding: JSON.stringify([app.getPath('userData'), resolveGuguHome(process.env)]),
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
  }))
}

export function createAccountClosureV2Recovery(deps: {
  serverMode: boolean
  bootReady: () => boolean
  authStateKnown: () => boolean
  desktopClosureV2Host: () => Promise<DesktopClosureV2Service>
  mainWindow: () => BrowserWindow | null
}): () => void {
  const { serverMode, bootReady, authStateKnown, desktopClosureV2Host, mainWindow } = deps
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
        if (mainWindow() && !mainWindow()!.isDestroyed()) mainWindow()!.webContents.send('account-closure:v2-changed')
      }
    })().catch(() => {
      // Protected original intent remains available to explicit recovery. Do not
      // log request bodies, tokens, underlying transport errors or result JSON.
      createLogger('account-closure').warn('Original account closure recovery remains pending')
    }).finally(() => { recoveryRunning = false })
  }
}

export function createDesktopSessionAdmission(deps: {
  serverMode: boolean
  accountId: () => string | null
  bootReady: () => boolean
  desktopClosureHost: () => Pick<DesktopClosureService, 'isPaused'>
}): NonNullable<Parameters<EmdashBridgeModule['setSessionAdmissionPreparation']>[0]> {
  const { serverMode, accountId, bootReady, desktopClosureHost } = deps
  return async (_sessionId, text) => {
    if (!serverMode) {
      const owner = accountId()
      if (!owner || !bootReady() || await desktopClosureHost().isPaused(owner)) throw new ClosureFailure('closure_not_prepared')
    }
    return { text, accepted: async () => {} }
  }
}

export function createDesktopClosureAuthMutation(deps: {
  serverMode: boolean
  ready: () => Promise<void>
  desktopClosureHost: () => Pick<DesktopClosureService, 'underAuth' | 'requireAuthWrite'>
}) {
  const { serverMode, ready, desktopClosureHost } = deps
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

export function createDesktopClosureV2Host(
  readDeps: () => Omit<DesktopClosureV2HostDeps, 'desktopClosureV2Service' | 'setDesktopClosureV2Service'>,
): () => Promise<DesktopClosureV2Service> {
  let service: DesktopClosureV2Service | undefined
  return () => getDesktopClosureV2Host({
    ...readDeps(),
    desktopClosureV2Service: () => service,
    setDesktopClosureV2Service: value => (service = value),
  })
}
