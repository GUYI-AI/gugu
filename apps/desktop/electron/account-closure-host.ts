import { app, type BrowserWindow } from 'electron'
import { dirname, join, sep } from 'path'
import { resolveGuguHome, type DeviceRuntimeHost } from '@gugu/core'
import { clearHumanAuthSession, readHumanAuthSession } from '@gugu/core/local/identity/humanAuthSession'
import { createProcessClosureHost } from './account-closure/process-host'
import { windowSeal, type createAccountProcessHost } from './account-process/account-process-host'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { createLogger, currentLogFile, switchLogFileForOwner } from './lib/logger'
import { createClosureV2Http } from './account-closure/v2-http'
import { closureV2Auth } from './account-closure/v2-auth'
import type { createClosureHost, createDesktopClosureV2Service } from './account-closure/v2-service'
import { ClosureFailure } from './account-closure/receipts'
import type { PushedRuntimeAuth } from './runtime-auth-provider'
import type { createProjectionDeviceRuntime } from './projection-device-runtime'
import type { createNativeFileHost } from './nativeFileHost'
import type { registerErrorSummaryConsent } from './error-summary-consent-host'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DesktopClosureService = ReturnType<typeof createClosureHost>
type DesktopClosureV2Service = ReturnType<typeof createDesktopClosureV2Service>

interface ClosureHostContext {
  accountProcessHost: ReturnType<typeof createAccountProcessHost> | null
  state: { pushedHumanAuth: PushedRuntimeAuth; humanAuthRevision: number; readonly sessionLifeBooted: boolean; readonly deviceRuntimeHost: DeviceRuntimeHost | null }
  humanAuthUserId: () => string | null
  bootedSessionLife: () => ReturnType<EmdashBridgeModule['sessionLife']>
}

export interface DesktopClosureHostDeps extends ClosureHostContext {
  loadEmdashBridge: () => EmdashBridgeModule | null
  serverMode: boolean
  state: ClosureHostContext['state'] & { readonly desktopClosureBootReady: boolean; desktopClosureService: DesktopClosureService | undefined }
  errorSummaryConsent: () => ReturnType<typeof registerErrorSummaryConsent>
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  nativeFiles: ReturnType<typeof createNativeFileHost>
  onHumanAuthSessionChanged: () => void
}

export function getDesktopClosureHost({
  serverMode, state, loadEmdashBridge, humanAuthUserId, bootedSessionLife, accountProcessHost,
  errorSummaryConsent, projectionDeviceRuntime, nativeFiles, onHumanAuthSessionChanged,
}: DesktopClosureHostDeps): DesktopClosureService {
  if (serverMode || !state.desktopClosureBootReady) throw new ClosureFailure('closure_storage_unavailable')
  if (state.desktopClosureService) return state.desktopClosureService
  const userData = app.getPath('userData')
  const identity = {
    profileBinding: JSON.stringify([userData, resolveGuguHome(process.env)]),
    // Undefined means the window has yet to report identity. Null means it confirmed sign-out.
    currentOwner: async () => state.pushedHumanAuth === undefined ? undefined : humanAuthUserId(),
    async clearAuthMirror(ownerId: string) {
      const owner = humanAuthUserId()
      if (owner !== null && owner !== ownerId) throw new ClosureFailure('wrong_local_owner')
      const mirror = await readHumanAuthSession()
      if (mirror && mirror.user_id !== ownerId) throw new ClosureFailure('wrong_local_owner')
      if (mirror) await clearHumanAuthSession()
      state.pushedHumanAuth = null
      state.humanAuthRevision += 1
      errorSummaryConsent().identityChanged()
      projectionDeviceRuntime.invalidate()
      await nativeFiles.ownerChanged(null)
      onHumanAuthSessionChanged()
    },
  }
  if (accountProcessHost) return state.desktopClosureService = createProcessClosureHost({
    ...identity, userData, seal: windowSeal, processes: accountProcessHost,
  })
  const bridge = loadEmdashBridge()
  if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
  return state.desktopClosureService = bridge.createDesktopAccountClosureHost({
    ...identity,
    async stopOwner(ownerId) {
      if (!state.sessionLifeBooted) throw new ClosureFailure('closure_not_prepared')
      const host = state.deviceRuntimeHost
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
  })
}

export interface DesktopClosureV2HostDeps extends ClosureHostContext {
  desktopClosureReady: { promise: Promise<void> }
  desktopClosureHost: () => DesktopClosureService
  localDeviceId: (options: { owner: string }) => Promise<string | null>
}

export function createDesktopClosureV2Host(readDeps: () => DesktopClosureV2HostDeps): () => Promise<DesktopClosureV2Service> {
  let service: DesktopClosureV2Service | undefined
  async function getHost({
    state, desktopClosureReady, desktopClosureHost, localDeviceId, accountProcessHost,
    bootedSessionLife, humanAuthUserId,
  }: DesktopClosureV2HostDeps): Promise<DesktopClosureV2Service> {
    await desktopClosureReady.promise
    return service ??= desktopClosureHost().createV2({
      auth: async () => closureV2Auth(state.pushedHumanAuth),
      http: createClosureV2Http({ baseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey() }),
      async deviceId(owner) {
        const id = await localDeviceId({ owner })
        if (!id) throw new ClosureFailure('closure_not_prepared')
        return id
      },
      async resumeOwner(ownerId) {
        if (accountProcessHost) {
          await accountProcessHost.resume(ownerId)
          return
        }
        if (!state.sessionLifeBooted) throw new ClosureFailure('closure_not_prepared')
        await bootedSessionLife().signIn(ownerId, async () => desktopClosureHost().underAuth(async () => {
          if (humanAuthUserId() !== ownerId || await desktopClosureHost().isPaused(ownerId)) throw new ClosureFailure('wrong_local_owner')
          // Invalidate Auth permits which drained before this newly explicit start.
          // Later permits must queue their own lifecycle drain behind this start.
          state.humanAuthRevision += 1
        }))
        state.deviceRuntimeHost?.notifyAuthChanged()
      },
    })
  }
  return () => getHost(readDeps())
}

export function createAccountClosureV2Recovery({ serverMode, state, desktopClosureV2Host }: {
  serverMode: boolean
  state: Readonly<{ desktopClosureBootReady: boolean; pushedHumanAuth: PushedRuntimeAuth; mainWindow: BrowserWindow | null }>
  desktopClosureV2Host: () => Promise<DesktopClosureV2Service>
}): () => void {
  let recoveryRunning = false
  return () => {
    // No new operation, policy admission, resend or confirm on startup/Auth loss.
    // A signed-in B discovers only B. Unknown native identity waits for its push.
    if (serverMode || !state.desktopClosureBootReady || state.pushedHumanAuth === undefined || recoveryRunning) return
    recoveryRunning = true
    void (async () => {
      const host = await desktopClosureV2Host(), pending = await host.discover()
      if (pending && pending.phase !== 'local-complete') {
        await host.recover(pending.handle)
        const window = state.mainWindow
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
