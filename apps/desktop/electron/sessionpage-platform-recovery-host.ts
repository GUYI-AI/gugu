// The session page's platform credential recovery wiring, split out of main.ts: the option objects of the platform
// hooks and of the recovery coordinator, the resume reconcile, and the session-page reap. main.ts keeps both
// constructions (`createSessionpagePlatformHooks(...)`, `new SessionpagePlatformRecoveryCoordinator(...)`), the
// `reconcileSessionpagePlatformOnResume` assignment and the `runSessionpageReap` local const at the places they stood.
import type { BrowserWindow } from 'electron'
import type { RuntimeAuthProvider } from '@gugu/core'
import { resolveSessionpageCredentialLifecycle } from '@gugu/session-plugins/agents'
import { createLogger } from './lib/logger'
import { loadCustomModels } from './sessionpage/host-api/platform-models'
import type { SessionpageLocalDeliveryRouter } from './sessionpage/session-injection'
import { opencodeServeAttachSessionDelivery } from './sessionpage/opencode-serve-attach-delivery'
import { teardownSessionpageSessionRuntimes } from './sessionpage/sessionpage-session-runtime-registry'
import { resumeAllCodexAppServerTurnWaiters } from './sessionpage/codex-app-server-delivery'
import * as codexPtyProvisioning from './sessionpage/codex-pty-provisioning'
import { reconcileSessionpageAgents } from './sessionpage/sessionpage-agent-reaper'
import {
  expiredPlatformModelSessions,
  platformCredentialGenerationForSession,
  platformRequestsUseCredentialProxy,
  reissueExpiredPlatformModelForSession,
} from './sessionpage/sessionpage-platform-model'
import type { createSessionpagePlatformHooks, SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import { forgetSessionAppScope } from './extension-gateway'
import type { DesktopGuguMcpHost } from './acp-engine-utils'
import type { createAccountAuth } from './foundation/account'
import { sessionpageSurfaceKey } from './sessionpage/session-surface'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type SessionpagePlatformHooksOptions = Parameters<typeof createSessionpagePlatformHooks>[0]
type SessionpagePlatformRecoveryOptions = ConstructorParameters<typeof SessionpagePlatformRecoveryCoordinator>[0]

/** What the platform hooks' options read from main.ts and from app.whenReady's `if (emdash)` block. */
export interface SessionpagePlatformHooksOptionsDeps {
  /** main.ts `let authProvider`, as the getter main.ts always passed (see the #5092 note at the call). */
  authProvider: () => RuntimeAuthProvider | null
  /** The callback's `sessionpageIdentityDeps`, a const declared before the construction. */
  provisionDeps: SessionpagePlatformHooksOptions['provisionDeps']
  /** The callback's `sessionpageProvisionDeps`, a const declared after the construction: the thunk main.ts always passed. */
  ptyProvisionDeps: NonNullable<SessionpagePlatformHooksOptions['ptyProvisionDeps']>
  /** main.ts `let sessionpagePlatformRecovery`: assigned after the construction, so read on each callback. */
  sessionpagePlatformRecovery: () => SessionpagePlatformRecoveryCoordinator | null
}

/** The options object `createSessionpagePlatformHooks` receives in main.ts; the callbacks run later. */
export function sessionpagePlatformHooksOptions(deps: SessionpagePlatformHooksOptionsDeps): SessionpagePlatformHooksOptions {
  const { authProvider, provisionDeps, ptyProvisionDeps, sessionpagePlatformRecovery } = deps
  return {
    authProvider,
    provisionDeps,
    ptyProvisionDeps,
    // 两家 detachedInference 拓扑各自回答自己那台推理进程;一条 conversation 只属于其中一家。
    inferenceProcessLive: (sessionId) =>
      codexPtyProvisioning.hasLiveSession(sessionId)
      || opencodeServeAttachSessionDelivery.hasLiveServe(sessionId),
    onPlatformCredentialExpired: async (target) => {
      sessionpagePlatformRecovery()?.markExpired(target)
    },
    onPlatformCredentialObservation: (sessionId, observation) => {
      sessionpagePlatformRecovery()?.recordObservation(sessionId, observation)
    },
    onPlatformSessionEnded: (sessionId) => { sessionpagePlatformRecovery()?.forget(sessionId) },
    onHostResume: resumeAllCodexAppServerTurnWaiters,
    // A session binds its own custom provider independently of harness account defaults.
    // 动态 import:连接那一层在加载时读库,与 agent-run-context 里同一个理由。
    connectionModel: async ({ providerId, surface, sessionId, sourceSessionId }) => {
      const { resolveCustomModelLaunch } = await loadCustomModels()
      const connection = await resolveCustomModelLaunch(providerId, sessionId, sourceSessionId)
      if (!connection) return null
      const { connectionModelLaunch } = await import('./sessionpage/connection-model-launch')
      createLogger('sessionpage/platform').info(
        { providerId, surface, connectionId: connection.connectionId },
        'Custom model bound to session',
      )
      return connectionModelLaunch({ providerId, surface, ...connection })
    },
    env: process.env,
  }
}

/** What the recovery coordinator's options read from main.ts and from app.whenReady's `if (emdash)` block. */
export interface SessionpagePlatformRecoveryOptionsDeps {
  /** The callback's `const emdash`; `sessionBootTasks` is read when the options are built, as before. */
  emdash: EmdashBridgeModule
  /** main.ts `let sessionpagePlatformRecoveryHooks`, read on each resolve. */
  sessionpagePlatformRecoveryHooks: () => SessionpagePlatformHooks | null
  /** main.ts `let mainWindow`, read on each state change. */
  mainWindow: () => BrowserWindow | null
  /** main.ts function declarations. */
  loadEmdashBridge: () => EmdashBridgeModule | null
  getSessionpageLocalDelivery: () => SessionpageLocalDeliveryRouter
}

/** The options object `new SessionpagePlatformRecoveryCoordinator` receives in main.ts; the callbacks run later. */
export function sessionpagePlatformRecoveryOptions(deps: SessionpagePlatformRecoveryOptionsDeps): SessionpagePlatformRecoveryOptions {
  const { emdash, sessionpagePlatformRecoveryHooks, mainWindow, loadEmdashBridge, getSessionpageLocalDelivery } = deps
  /** The conversation-keyed owner of a credential target, if it declares that target's provider × surface. */
  const credentialOwnerOf = async (target: { sessionId: string; providerId: string; surface: string }) => {
    const owner = await getSessionpageLocalDelivery().deliveryTargetForSession(target.sessionId)
    const session = owner ? await owner.target.sessionProviderSurface(owner.deliveryKey) : null
    return session?.providerId === target.providerId && session.surface === target.surface ? owner!.target : null
  }
  return {
    bootTasks: emdash.sessionBootTasks,
    isExpired: (sessionId) => expiredPlatformModelSessions().includes(sessionId),
    resolveTarget: (sessionId) => sessionpagePlatformRecoveryHooks()?.targetForSession(sessionId) ?? null,
    currentGeneration: platformCredentialGenerationForSession,
    requestCredentialsManaged: (target) => platformRequestsUseCredentialProxy(target.sessionId),
    credentialLifecycleFor: (target) => resolveSessionpageCredentialLifecycle(target.providerId, target.surface),
    refresh: async (target) => {
      if (!await reissueExpiredPlatformModelForSession(target.sessionId)) {
        throw new Error('platform credential original-process refresh did not establish a new lease')
      }
    },
    reopen: async (target) => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('任务页运行时不可用，无法恢复平台会话')
      const reload = () => emdash.reloadEmdashSession({
        sessionId: target.sessionId,
        reason: 'platform-credential-expired',
      })
      if (target.credentialGeneration) {
        await emdash.withEmdashPlatformSessionRestart(target.sessionId, target.credentialGeneration, reload)
      } else {
        await reload()
      }
    },
    waitUntilReady: async (target) => {
      // Native owners must expose an admission waiter. Lookup is the router's own conversation-keyed owner and its
      // declared session surface, never a provider-specific lifecycle branch.
      const owner = await credentialOwnerOf(target)
      if (!owner) throw new Error(`sessionpage credential owner is not live for ${target.providerId}/${target.surface}`)
      if (!owner.waitUntilReady) {
        throw new Error(`sessionpage owner ${owner.deliveryTargetName ?? 'unknown'} has no admission waiter`)
      }
      await owner.waitUntilReady(target.sessionId)
    },
    isTurnInFlight: async (target) => {
      const owner = await credentialOwnerOf(target)
      return owner?.isSessionTurnInFlight ? await owner.isSessionTurnInFlight(target.sessionId) : false
    },
    onStateChange: (target, state) => {
      createLogger('sessionpage/platform').info({
        sessionId: target.sessionId,
        status: state.status,
        ...(state.observation ? { observation: state.observation } : {}),
        ...(state.error ? { error: state.error } : {}),
      }, '平台凭据恢复状态变化')
      mainWindow()?.webContents.send('session:platform-recovery-changed', {
        ...target,
        status: state.status,
        ...(state.error ? { error: state.error } : {}),
      })
    },
  }
}

/** main.ts `reconcileSessionpagePlatformOnResume`'s value: re-arm the turn waiters, then reconcile expired sessions. */
export function createReconcileSessionpagePlatformOnResume(deps: {
  /** The callback's `sessionpagePlatformHooks` and `recovery`, both consts declared before the assignment. */
  sessionpagePlatformHooks: SessionpagePlatformHooks
  recovery: SessionpagePlatformRecoveryCoordinator
}): () => Promise<void> {
  const { sessionpagePlatformHooks, recovery } = deps
  return async () => {
    await sessionpagePlatformHooks.onHostResume()
    await recovery.reconcileExpired()
  }
}

/** What the session-page reap reads from main.ts and from app.whenReady's `if (emdash)` block. */
export interface RunSessionpageReapDeps {
  /** The callback's `const emdash`; its members are read when the reap runs, as before. */
  emdash: EmdashBridgeModule
  /** The callback's `getSessionpageAuth` (`mainAccount.sessionpageAuth`), a const declared before the reap. */
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
  /** main.ts's module-level `localDeviceId`, initialized before app.whenReady's callback runs. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `let primaryGuguMcpHost`, read when a session is disposed. */
  primaryGuguMcpHost: () => DesktopGuguMcpHost | null
}

/** main.ts `runSessionpageReap`: one session-page reap pass, logged and never thrown. */
export function createRunSessionpageReap(deps: RunSessionpageReapDeps) {
  const { emdash, getSessionpageAuth, localDeviceId, primaryGuguMcpHost } = deps
  return (reason: string): void => {
    void reconcileSessionpageAgents({
      onFailure: (operation, taskId, error) => emdash.sessionBootTasks.record(operation, taskId, error),
      getAuth: getSessionpageAuth,
      resolveDeviceId: localDeviceId,
      getInventory: () => emdash.emdashSessionpageInventory(),
      disposeSession: async (sessionId) => {
        await teardownSessionpageSessionRuntimes(sessionId)
        await primaryGuguMcpHost()?.revoke(sessionpageSurfaceKey(sessionId))
        forgetSessionAppScope(sessionpageSurfaceKey(sessionId))
      },
      env: process.env,
    })
      .then(({ reapedAgents, archivedGroups }) => {
        // Always log the boot passes (a silent "nothing happened" is indistinguishable from "never ran" —
        // that ambiguity already hid an ordering bug once). Per-trigger passes log only when they act,
        // since a plain tab detach fires the trigger too and would otherwise spam the log.
        if (reason.startsWith('boot') || reapedAgents || archivedGroups) {
          console.log(
            `[sessionpage] session-page reap (${reason}): reaped ${reapedAgents} agent(s), archived ${archivedGroups} group(s)`,
          )
        }
      })
      .catch((err) => console.warn(`[sessionpage] session-page reap (${reason}) failed: ${(err as Error).message}`))
  }
}
