import { app, type BrowserWindow } from 'electron'
import { dirname, join, sep } from 'path'
import { resolveGuguHome, type DeviceRuntimeHost } from '@gugu/core'
import { readCachedDeviceId } from '@gugu/core/cloud/deviceRuntime'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { createLogger, currentLogFile, switchLogFileForOwner } from './lib/logger'
import { closureV2Auth } from './account-closure/v2-auth'
import type { createDesktopClosureV2Service } from './account-closure/v2-service'
import { ClosureFailure } from './account-closure/receipts'
import { accountHomeEnv, type ClosureAccounts } from './account-closure/service'
import { makeIdentityClient } from './supabase'
import type { PushedRuntimeAuth } from './runtime-auth-provider'
import type { createProjectionDeviceRuntime } from './projection-device-runtime'
import type { createNativeFileHost } from './nativeFileHost'
import type { registerErrorSummaryConsent } from './error-summary-consent-host'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DesktopClosureService = ReturnType<EmdashBridgeModule['createDesktopAccountClosureHost']>
type DesktopClosureV2Service = ReturnType<typeof createDesktopClosureV2Service>

interface ClosureHostContext {
  loadEmdashBridge: () => EmdashBridgeModule | null
  state: { pushedHumanAuth: PushedRuntimeAuth; humanAuthRevision: number; readonly sessionLifeBooted: boolean; readonly deviceRuntimeHost: DeviceRuntimeHost | null }
  humanAuthUserId: () => string | null
  bootedSessionLife: () => ReturnType<EmdashBridgeModule['sessionLife']>
  /** Set where each account runs in its own process; null where the window runs the sessions itself. */
  accounts: ClosureAccounts | null
}

export interface DesktopClosureHostDeps extends ClosureHostContext {
  serverMode: boolean
  state: ClosureHostContext['state'] & { readonly desktopClosureBootReady: boolean; desktopClosureService: DesktopClosureService | undefined }
  errorSummaryConsent: () => ReturnType<typeof registerErrorSummaryConsent>
  projectionDeviceRuntime: ReturnType<typeof createProjectionDeviceRuntime>
  nativeFiles: ReturnType<typeof createNativeFileHost>
  onHumanAuthSessionChanged: () => void
}

const profileBinding = () => JSON.stringify([app.getPath('userData'), resolveGuguHome(process.env)])

const accountDeviceId = (accounts: ClosureAccounts, ownerId: string) =>
  readCachedDeviceId(accountHomeEnv(accounts.directory(ownerId)), ownerId)

/**
 * @@@closure-device-session - The server seals a device only for the sign-in that last wrote its row
 * (`gugu_devices.auth_session_id`, set by a trigger on each change of `last_seen_at`), and one closure is one sign-in
 * throughout: the window's. Where the account runs in its own process, that process wrote the row under a sign-in of its
 * own, so once it has ended the window writes `last_seen_at` once, which binds the row to the window's sign-in. The
 * server refuses every later write of a sealed device, this one too: a closure prepared again (a new code after the
 * device was sealed) finds the row as the first preparation claimed it. After a cancel the process's next heartbeat takes
 * the row back.
 */
async function claimAccountDevice(accounts: ClosureAccounts, ownerId: string, auth: PushedRuntimeAuth) {
  const session = closureV2Auth(auth)
  if (session?.ownerId !== ownerId) throw new ClosureFailure('wrong_local_owner')
  const { error } = await makeIdentityClient(session.accessToken).from('gugu_devices')
    .update({ last_seen_at: new Date().toISOString() }).eq('device_id', await accountDeviceId(accounts, ownerId))
  if (error && error.message !== 'DEVICE_CLOSURE_PREPARING') throw new Error(error.message)
}

export function getDesktopClosureHost({
  serverMode, state, loadEmdashBridge, humanAuthUserId, bootedSessionLife,
  errorSummaryConsent, projectionDeviceRuntime, nativeFiles,
  onHumanAuthSessionChanged, accounts,
}: DesktopClosureHostDeps): DesktopClosureService {
  if (serverMode || !state.desktopClosureBootReady) throw new ClosureFailure('closure_storage_unavailable')
  const bridge = loadEmdashBridge()
  if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
  return state.desktopClosureService ??= bridge.createDesktopAccountClosureHost({
    profileBinding: profileBinding(),
    accounts,
    // Undefined means the window has yet to report identity. Null means it confirmed sign-out.
    currentOwner: async () => state.pushedHumanAuth === undefined ? undefined : humanAuthUserId(),
    async stopOwner(ownerId) {
      if (accounts) {
        await accounts.stop(ownerId)
        await claimAccountDevice(accounts, ownerId, state.pushedHumanAuth)
        return
      }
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
    async clearAuthMirror(ownerId) {
      const owner = humanAuthUserId()
      if (owner !== null && owner !== ownerId) throw new ClosureFailure('wrong_local_owner')
      state.pushedHumanAuth = null
      state.humanAuthRevision += 1
      errorSummaryConsent().identityChanged()
      projectionDeviceRuntime.invalidate()
      await nativeFiles.ownerChanged(null)
      onHumanAuthSessionChanged()
      await accounts?.signOut(ownerId)
    },
  })
}

export interface DesktopClosureV2HostDeps extends ClosureHostContext {
  desktopClosureReady: { promise: Promise<void> }
  desktopClosureHost: () => DesktopClosureService
  localDeviceId: () => Promise<string | null>
}

export function createDesktopClosureV2Host(readDeps: () => DesktopClosureV2HostDeps): () => Promise<DesktopClosureV2Service> {
  let service: DesktopClosureV2Service | undefined
  async function getHost({
    state, desktopClosureReady, loadEmdashBridge, desktopClosureHost, localDeviceId,
    bootedSessionLife, humanAuthUserId, accounts,
  }: DesktopClosureV2HostDeps): Promise<DesktopClosureV2Service> {
    await desktopClosureReady.promise
    const bridge = loadEmdashBridge()
    if (!bridge) throw new ClosureFailure('closure_storage_unavailable')
    return service ??= bridge.createDesktopAccountClosureV2Host({
      profileBinding: profileBinding(),
      local: desktopClosureHost(),
      auth: async () => closureV2Auth(state.pushedHumanAuth),
      // An account's process has ended by the time its device is sealed: its id is read from its folder.
      deviceId: async () => {
        const owner = humanAuthUserId()
        const id = accounts ? owner && await accountDeviceId(accounts, owner) : await localDeviceId()
        if (!id) throw new ClosureFailure('closure_not_prepared')
        return id
      },
      async resumeOwner(ownerId) {
        if (!state.sessionLifeBooted) throw new ClosureFailure('closure_not_prepared')
        await bootedSessionLife().signIn(ownerId, async () => desktopClosureHost().underAuth(async () => {
          if (humanAuthUserId() !== ownerId || await desktopClosureHost().isPaused(ownerId)) throw new ClosureFailure('wrong_local_owner')
          // Invalidate Auth permits which drained before this newly explicit start.
          // Later permits must queue their own lifecycle drain behind this start.
          state.humanAuthRevision += 1
        }))
        state.deviceRuntimeHost?.notifyAuthChanged()
      },
      baseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(),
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

export function createDesktopSessionAdmission({ serverMode, accountHeld, accountId, bootReady, desktopClosureHost }: {
  serverMode: boolean
  accountHeld: boolean
  accountId: () => string | null
  bootReady: () => boolean
  desktopClosureHost: () => Pick<DesktopClosureService, 'isPaused'>
}): NonNullable<Parameters<EmdashBridgeModule['setSessionAdmissionPreparation']>[0]> {
  return async (_sessionId, text) => {
    if (accountHeld) throw new ClosureFailure('closure_not_prepared')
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
