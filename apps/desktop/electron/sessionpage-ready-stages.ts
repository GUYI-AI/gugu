import { app, ipcMain, type BrowserWindow } from 'electron'
import type { DeviceRuntimeHost, RuntimeAuthProvider } from '@gugu/core'
import type { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { createLogger } from './lib/logger'
import { SESSION_SHELL_CHANNELS } from '../src/session/shared/lib/ipc/shell-port'
import { invokeRendererAuth } from './ipc-bridge'
import { createBootOwnerReader } from './sessionpage/boot-owner'
import { createLocalSessionsOfAgents, createRemoteCaller, createResolvePrefixes, createSenderBinding, createSessionMessageRouter, createUnifiedSessionMessage } from './session-message-routing'
import { createLocalSessionActionDispatcher } from './local-session-actions'
import { installCrossMachineSessionHost } from './cross-machine-host'
import { installLocalSessionLiveHooks, subscribeToLocalSessionStatus } from './sessionpage/desktop-delivery-lifecycle'
import { installSessionLifeSourceHost } from './sessionpage/life-source-host'
import { installDesktopPasswordVaultHost } from './password-vault/desktop-host-wiring'
import { startSessionpageAgentArchivalSync } from './sessionpage/sessionpage-agent-archival'
import { installDesktopSessionIdentity, startSessionIdentityPublication } from './sessionpage/desktop-identity-boot'
import { installTeamActivityTransport } from './sessionpage/team-activity-transport'
import { createDesktopOwnerConnectionRuntime } from './sessionpage/desktop-owner-connections'
import { createDesktopSessionAdmission } from './account-closure-host'
import { installDesktopProjectHost } from './sessionpage/desktop-project-host'
import { provisionSessionpageAgentForSession, setSessionpageAgentCardRevoker } from './sessionpage/emdash-agent-provisioning'
import { installSessionpagePlatformRecovery } from './sessionpage-platform-boot'
import { createDesktopSessionTuiHostContext, createEmdashPtyChatStartupEnvelope, createEmdashPtySessionpageHook, createEmdashPtySessionpageTeardown, createLandChatPageFirstTurn, createSessionpagePtyHook } from './sessionpage-pty-start'
import { createRunSessionpageReap } from './sessionpage-platform-recovery-host'
import { createHostLocalSessionSource } from './sessionpage/local-session-source'
import { createSessionMcpStartupHooks } from './sessionpage/mcp-ready-gate'
import { createSessionpageMcpInjector } from './sessionpage-mcp-injector'
import { listCustomModelEffortFacts } from './model-access'
import { sessionpagePlatformGate } from './sessionpage/sessionpage-platform-catalog'
import { installSessionTestHooks } from './session-test-hooks'
import { syncResourceMonitorPermission } from './sessionpage/resource-monitor-host'
import { restorePlatformRelaySessions } from './sessionpage/sessionpage-platform-model'
import { startSessionBootRoster } from './sessionpage/boot-roster'
import { createSessionpageBootContinuation } from './sessionpage-boot-continuation'
import type { DesktopGuguMcpHost } from './acp-engine-utils'
import type { createAccountAuth } from './foundation/account'
import type { ServerAuthProvider } from './server/server-auth'
import type { createLocalSessionActionPort, LocalSessionActionDispatcherDeps } from './local-session-actions'
import type { HostLocalSessionSource } from './sessionpage/local-session-source'
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import type { installSessionIntegrationMcp } from './sessionpage/session-integration-mcp-host'
import type { createAppGatewayRuntimeHost } from './app-gateway-runtime-host'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type Account = ReturnType<typeof createAccountAuth>
type Closure = Parameters<typeof createDesktopSessionAdmission>[0]['desktopClosureHost']
type PasswordVault = Parameters<typeof installDesktopPasswordVaultHost>[0]
type Identity = Parameters<typeof installDesktopSessionIdentity>[0]
type FirstTurn = Parameters<typeof createLandChatPageFirstTurn>[0]
type McpInjector = Parameters<typeof createSessionpageMcpInjector>[0]
type Continuation = Parameters<typeof createSessionpageBootContinuation>[0]

interface SessionReadyState {
  readonly authProvider: RuntimeAuthProvider | null
  readonly serverAuth: ServerAuthProvider | null
  readonly mainWindow: BrowserWindow | null
  readonly deviceRuntimeHost: DeviceRuntimeHost | null
  readonly primaryGuguMcpHost: DesktopGuguMcpHost | null
  readonly crossMachineRequester: ReturnType<typeof createDeviceRpcRequester> | null
  readonly emdashBridge: EmdashBridgeModule | null
  readonly isQuitting: boolean
  sessionpagePlatformRecovery: SessionpagePlatformRecoveryCoordinator | null
  sessionpagePlatformRecoveryHooks: SessionpagePlatformHooks | null
  desktopClosureBootReady: boolean
  watchOwnerConnections: (() => void) | null
  notifyNativePublicationIdentityChanged: (() => void) | null
  adoptCloudSessionNames: (() => Promise<void>) | null
  reconcileSessionpagePlatformOnResume: (() => Promise<void>) | null
  sessionpageArchival: ReturnType<typeof startSessionpageAgentArchivalSync> | undefined
  sessionpageLocalSessionSource: HostLocalSessionSource | null
  sessionpageAgentRehydration: Promise<void>
}

interface SessionReadyDeps extends Pick<LocalSessionActionDispatcherDeps,
  'crossMachine' | 'deviceActionCaller' | 'deviceActionsRuntime' | 'getSessionpageLocalDelivery' | 'localSessionPeers'> {
  state: SessionReadyState
  SERVER_MODE: boolean
  activeTeamMember: () => string | null
  accountId: Account['accountId']
  readAuth: Account['auth']
  desktopAuthProvider: Account['provider']
  getSessionpageAuth: Account['sessionpageAuth']
  localDeviceId: Identity['localDeviceId']
  onSessionpageSessionLive: Parameters<typeof installLocalSessionLiveHooks>[1]
  setLocalSessionActionDispatcher: ReturnType<typeof createLocalSessionActionPort>['set']
  ensureSessionpageSessionReady: Parameters<typeof installCrossMachineSessionHost>[0]['ensureSessionpageSessionReady']
  kickInboxForAgent: Parameters<typeof subscribeToLocalSessionStatus>[1]
  settleSessionLifeSources: Parameters<typeof installSessionLifeSourceHost>[1]
  desktopClosureHost: () => ReturnType<Closure> & { isSealed(owner: string): Promise<boolean> }
  appPresence: PasswordVault['appPresence']
  notifyPasswordVault: PasswordVault['notify']
  tellRenamedAgentsSession: Identity['tellRenamedAgentsSession']
  notifyAgentRenamed: Identity['notifyAgentRenamed']
  revokeAgentCards: Parameters<typeof setSessionpageAgentCardRevoker>[0]
  getLocalDeviceSelfSnapshot: FirstTurn['getLocalDeviceSelfSnapshot']
  envelopeSenderIdentities: FirstTurn['envelopeSenderIdentities']
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
  integrationMcp: Pick<ReturnType<typeof installSessionIntegrationMcp>, 'currentHost'>
  currentAppGatewayHost: ReturnType<typeof createAppGatewayRuntimeHost>['currentHost']
  appActionsFor: McpInjector['appActionsFor']
  runLocalSessionAction: McpInjector['runLocalSessionAction']
  sessionSocialBridge: McpInjector['sessionSocialBridge']
  loadEmdashBridge: () => EmdashBridgeModule | null
  autonomyDebugLogger: Parameters<typeof createSessionpagePtyHook>[0]['autonomyDebugLogger']
  createDeviceSessionpageBridge: Parameters<typeof installSessionTestHooks>[0]['createDeviceSessionpageBridge']
  desktopClosureReady: PromiseWithResolvers<void>
  resumeAccountClosureV2: () => void
  watchPlatformCredentialsBoot: (boot: Promise<void>) => void
  refreshPlatformCredentials: () => void
  watchSessionLifeBoot: (boot: Promise<void>) => void
  liveTmuxSessionIds: Parameters<typeof restorePlatformRelaySessions>[0]['liveSessions']
  startSessionpageAgentRehydration: (rehydration: Promise<void>) => void
  fatalSessionpageBoot: (error: unknown) => void
  reportMissingProject: Parameters<typeof createDesktopSessionTuiHostContext>[0]['reportMissingProject']
  bootRosterLog: Parameters<typeof startSessionBootRoster>[0]['log']
  reportBootFailure: (error: unknown) => void
  continuation: Omit<Continuation,
    'SERVER_MODE' | 'emdash' | 'desktopAuthProvider' | 'authProvider' | 'runSessionpageReap' |
    'localDeviceId' | 'bootOwnerWithin' | 'getSessionpageAuth'>
}

export function createSessionpageReadyStages(deps: SessionReadyDeps) {
  const {
    state, SERVER_MODE, accountId, readAuth, desktopAuthProvider, getSessionpageAuth, localDeviceId,
    getSessionpageLocalDelivery, onSessionpageSessionLive, crossMachine, localSessionPeers, deviceActionCaller,
    deviceActionsRuntime, setLocalSessionActionDispatcher, ensureSessionpageSessionReady, kickInboxForAgent,
    settleSessionLifeSources, desktopClosureHost, appPresence, notifyPasswordVault, tellRenamedAgentsSession,
    notifyAgentRenamed, revokeAgentCards, getLocalDeviceSelfSnapshot, envelopeSenderIdentities, handleShellChannel,
    integrationMcp, currentAppGatewayHost, appActionsFor, runLocalSessionAction, sessionSocialBridge,
    loadEmdashBridge, autonomyDebugLogger, createDeviceSessionpageBridge, desktopClosureReady, resumeAccountClosureV2,
    watchPlatformCredentialsBoot, refreshPlatformCredentials, watchSessionLifeBoot, liveTmuxSessionIds,
    startSessionpageAgentRehydration, fatalSessionpageBoot, reportMissingProject, bootRosterLog, reportBootFailure, continuation,
  } = deps

  function installDeliveryAndIdentity(emdash: EmdashBridgeModule) {
    const localDelivery = getSessionpageLocalDelivery()
    installLocalSessionLiveHooks(emdash, onSessionpageSessionLive)
    const bootOwnerWithin = createBootOwnerReader(() => state.serverAuth, invokeRendererAuth)
    const sessionMessageRouter = createSessionMessageRouter({
      sessionpagePlatformRecovery: () => state.sessionpagePlatformRecovery,
      localDelivery,
    })
    emdash.setSessionMessageRouter(sessionMessageRouter)
    const senderBinding = createSenderBinding()
    const localSessionsOfAgents = createLocalSessionsOfAgents({ localDelivery })
    const remoteCaller = createRemoteCaller({ emdash, crossMachine, senderBinding })
    const resolvePrefixes = createResolvePrefixes({ crossMachine, emdash })
    const unifiedSessionMessage = createUnifiedSessionMessage({
      emdash, crossMachine, localSessionPeers, remoteCaller, localSessionsOfAgents, resolvePrefixes,
    })
    setLocalSessionActionDispatcher(createLocalSessionActionDispatcher({
      emdash, authProvider: () => state.authProvider, senderBinding, remoteCaller, resolvePrefixes, unifiedSessionMessage,
      crossMachine, deviceActionCaller, deviceActionsRuntime, getSessionpageLocalDelivery, localSessionPeers,
    }))
    installCrossMachineSessionHost({
      emdash,
      readAuth,
      crossMachine,
      localSessionPeers,
      ensureSessionpageSessionReady,
    })
    subscribeToLocalSessionStatus(() => state.mainWindow, kickInboxForAgent)
    installSessionLifeSourceHost(emdash, settleSessionLifeSources)
    // @@@sessionpage TASKPAGE-FUSION — re-map every persisted session-page agent binding at boot so it stays
    // addressable BEFORE its session-page session reopens: a deliver to a mapped-but-not-live agent becomes
    // ordered local debt instead of silently passing through to a gugu-native engine spawn.
    // @@@sessionpage TASKPAGE-FUSION — deletion sync (spec ⑨「删除必同步」): reconcile the social-side
    // projection against the session page, reaping agents whose conversation was deleted and
    // archiving groups whose project is gone. Runs at boot (so removals made while gugu was closed still
    // converge) and on every session-page removal trigger. The reap itself is fail-loud/aggregated; here we only
    // log, because a failed reconcile must not take down the app — the next trigger retries it.
    installDesktopPasswordVaultHost({
      emdash,
      getSessionpageAuth,
      localDeviceId,
      crossMachine,
      crossMachineRequester: () => state.crossMachineRequester,
      mainWindow: () => state.mainWindow,
      SERVER_MODE,
      desktopClosureBootReady: () => state.desktopClosureBootReady,
      isAccountSealed: (owner) => desktopClosureHost().isSealed(owner),
      deviceActionsRuntime,
      appPresence,
      notify: notifyPasswordVault,
    })
    const sessionpageArchival = startSessionpageAgentArchivalSync({ getAuth: getSessionpageAuth, resolveDeviceId: localDeviceId,
      liveState: id => emdash.emdashSessionArchivalState(id),
      inventory: () => emdash.emdashSessionpageInventory(), subscribe: listener => emdash.onEmdashSessionpageReapTrigger(listener) })
    state.sessionpageArchival = sessionpageArchival
    app.once('will-quit', sessionpageArchival.stop)
    const sessionpageIdentityHost = installDesktopSessionIdentity({
      emdash,
      getSessionpageAuth,
      localDeviceId,
      getDeviceRuntimeHost: () => state.deviceRuntimeHost,
      tellRenamedAgentsSession,
      notifyAgentRenamed,
    })
    const sessionpageIdentityDeps = sessionpageIdentityHost.provisionDeps
    return { bootOwnerWithin, sessionpageIdentityHost, sessionpageIdentityDeps }
  }

  function publishSessionOwner(emdash: EmdashBridgeModule) {
    return emdash.setSessionNameOwner(accountId())
  }

  function installSessionActions(emdash: EmdashBridgeModule, identity: ReturnType<typeof installDeliveryAndIdentity>) {
    const { bootOwnerWithin, sessionpageIdentityHost, sessionpageIdentityDeps } = identity
    const { adoptSessionNames, nativeInbox } = startSessionIdentityPublication(emdash, sessionpageIdentityHost)
    state.notifyNativePublicationIdentityChanged = nativeInbox.identityChanged
    app.once('will-quit', installTeamActivityTransport(emdash.startTeamActivityUpload, deps.activeTeamMember, getSessionpageAuth, localDeviceId))
    const ownerConnections = createDesktopOwnerConnectionRuntime({
      emdash, getSessionpageAuth, getDeviceRuntimeHost: () => state.deviceRuntimeHost, localDeviceId,
    })
    state.watchOwnerConnections = ownerConnections.watch
    emdash.connectionLocal.setOwnerConnectionControl(ownerConnections)
    app.once('will-quit', () => { nativeInbox.dispose(); ownerConnections.dispose() })
    emdash.setSessionAdmissionPreparation(createDesktopSessionAdmission({
      serverMode: SERVER_MODE,
      accountId,
      bootReady: () => state.desktopClosureBootReady,
      desktopClosureHost,
    }))
    // 项目的跨设备身份由宿主的群对照维护。
    installDesktopProjectHost({ emdash, getSessionpageAuth, localDeviceId })
    setSessionpageAgentCardRevoker(revokeAgentCards)
    const { sessionpagePlatformHooks, reconcile } = installSessionpagePlatformRecovery({
      emdash,
      // Both the runtime auth and PTY provisioning arrive later.
      authProvider: () => state.authProvider,
      provisionDeps: sessionpageIdentityDeps,
      ptyProvisionDeps: () => sessionpageProvisionDeps,
      sessionpagePlatformRecovery: () => state.sessionpagePlatformRecovery,
      sessionpagePlatformRecoveryHooks: () => state.sessionpagePlatformRecoveryHooks,
      setHooks: (hooks) => { state.sessionpagePlatformRecoveryHooks = hooks },
      setRecovery: (recovery) => { state.sessionpagePlatformRecovery = recovery },
      mainWindow: () => state.mainWindow,
      loadEmdashBridge,
      getSessionpageLocalDelivery,
    })
    state.reconcileSessionpagePlatformOnResume = reconcile
    const landChatPageFirstTurn = createLandChatPageFirstTurn({
      getSessionpageAuth,
      localDeviceId,
      getLocalDeviceSelfSnapshot,
      envelopeSenderIdentities,
    })
    ipcMain.removeHandler(SESSION_SHELL_CHANNELS.ensureAgentAddress)
    handleShellChannel(SESSION_SHELL_CHANNELS.ensureAgentAddress, (_event, input: unknown) =>
      sessionpageIdentityHost.ensureAgentAddress(input as Parameters<typeof sessionpageIdentityHost.ensureAgentAddress>[0]),
    )
    const runSessionpageReap = createRunSessionpageReap({
      emdash,
      getSessionpageAuth,
      localDeviceId,
      primaryGuguMcpHost: () => state.primaryGuguMcpHost,
    })
    // The boot pass is kicked off only after bootEmdashModule resolves (see below) — it READS the session
    // backend's database, which bootEmdashModule is what initializes.
    if (!state.isQuitting) {
      const sessionpageLocalSessionSource = createHostLocalSessionSource(app.getPath('userData'))
      state.sessionpageLocalSessionSource = sessionpageLocalSessionSource
      emdash.setEmdashLocalSessionSource(sessionpageLocalSessionSource)
    }
    // 运行时分叉(侧边聊天)递自己的 view id + 来源会话:它没有会话页身份,provisioning 据此
    // 返回 null,归属与绑定一格都不动(见 SessionpageSessionInfo.sourceConversationId)。
    // spec agent-provisioning:显式命名过的会话用那个名字开户;缺席才落到「<引擎 label> <序号>」。
    emdash.setEmdashIdentityProvisioner(request =>
      provisionSessionpageAgentForSession({ ...request, surface: 'acp' }, sessionpageIdentityDeps))
    const { openedProviderSession, sessionToolsListed } = createSessionMcpStartupHooks(() => [
      state.primaryGuguMcpHost, integrationMcp.currentHost(), currentAppGatewayHost(),
    ])
    emdash.setEmdashMcpInjector(createSessionpageMcpInjector({
      authProvider: () => state.authProvider,
      primaryGuguMcpHost: () => state.primaryGuguMcpHost,
      emdashBridge: () => state.emdashBridge,
      appActionsFor,
      runLocalSessionAction,
      sessionSocialBridge,
      sessionpagePlatformHooks,
      landChatPageFirstTurn,
      openedProviderSession,
      sessionToolsListed,
    }))
    // @@@4972 会话发现工具的「咕咕提供的模型」—— 装进去的**就是** composer 那条 IPC(上面
    // SESSIONPAGE_PLATFORM_CATALOG_CHANNEL 的 handler)调的同一个函数。一个函数两个调用方,
    // 于是「agent 用 session_list_models 查到的」与「用户在下拉里看到的」不可能分岔。
    // ❌ 别在这里另加过滤或另算一份可用性:那就是第二份判据,它一定会漂。
    emdash.setPlatformModelCatalogResolver((query) => sessionpagePlatformHooks.listModels(query))
    emdash.setCustomModelEffortResolver((ids) => listCustomModelEffortFacts(desktopAuthProvider(), ids))
    // 同一道门的答案随 `agents.modelCatalog` 回给 composer;账号口与上面那条 IPC 同一个(现取,❌ 早到的一问落成 null)。
    emdash.setPlatformModelGate((query) => sessionpagePlatformGate({ ...query, authProvider: desktopAuthProvider() }))

    // @@@2503 平台额度注入器(Chat UI / ACP 侧)—— pty 钩子的孪生。结构刻意与它一致:先按契约判这一格
    // 能不能注入,再决定复用还是重签。Claude 走会话 `_meta`;Codex/OpenCode 走会话私有适配器的 spawn env。
    emdash.setEmdashPlatformInjector((info) => sessionpagePlatformHooks.acpInjector(info),
      async (info) => (await sessionpagePlatformHooks.acpPlatformModel(info)).accessSessionId)
    // @@@2503 会话结束 / ACP 运行时消失 → 结清令牌并删掉那份带令牌的 0600 settings 文档。
    // conversationId 为 null = 运行时整个没了,把 Chat UI 这一批全结清(终端会话那批的进程还活着,
    // 一起撤会把它们打成每轮 401)。
    emdash.setEmdashPlatformRelease((sessionId, expectedAccessSessionId, intent) =>
      sessionpagePlatformHooks.release(sessionId, expectedAccessSessionId, intent),
      (sessionId, generation) => sessionpagePlatformHooks.releaseForClosure?.(sessionId, generation)
        ?? Promise.reject(new Error('Platform closure release unavailable')))
    emdash.setEmdashPlatformCheckpoint((sessionId) => sessionpagePlatformHooks.checkpoint(sessionId))
    const sessionTuiHostContext = createDesktopSessionTuiHostContext({
      emdash,
      provisionDeps: sessionpageIdentityDeps,
      readAuthProvider: () => state.authProvider,
      getMcpHost: () => state.primaryGuguMcpHost,
      sessionSocialBridge,
      runLocalSessionAction,
      getPlatformRecovery: () => state.sessionpagePlatformRecovery,
      loadEmdashBridge,
      reportMissingProject,
    })
    const sessionpageProvisionDeps = sessionTuiHostContext.provisionDeps
    if (process.env.GUGU_DEBUG_AUTONOMY === '1') {
      autonomyDebugLogger.warn({}, 'main PTY hook installed')
    }
    // 宿主的 hook 返回 CodexPtyOverride(env: NodeJS.ProcessEnv);会话页那侧要 Record<string, string>。
    // 在注册这一层规整一次(definedEnv),❌ 不去改会话页的类型迁就宿主。
    const sessionpagePtyHook = createSessionpagePtyHook({
      autonomyDebugLogger,
      sessionpagePlatformHooks,
      sessionTuiHostContext,
    })
    emdash.setEmdashPtySessionpageHook(createEmdashPtySessionpageHook({ sessionpagePtyHook }))
    // #4653 —— PTY 腿上的注入器边界:对话页「新建 Agent」的首句在 pty 起来**之前**先落成一条真的
    // 咕咕消息,再把同一份 route=chat 信封交回去塞进这一家自己的启动槽(argv/stdin)。
    //
    // 与 ACP 腿共用 `landChatPageFirstTurn`,所以「首句怎么变成一条消息」两条腿只有一条链。
    // 这里多出来的只有身份供给:ACP 腿的注入器本来就拿着 `provisioned`,PTY 腿的 sessionpage hook 要
    // 等到 buildCommand 之后才跑,而信封必须在 buildCommand **之前**就位 —— 所以在这里自己解析一次。
    // `provisionSessionpageAgentForSession` 幂等,稍后 hook 里那次会拿到同一个身份;私聊 id 也已由
    // `openOwnerDirectChatForAgent` 写回 roster 缓存,于是那次物化能力包时读到的就是这条 DM。
    emdash.setEmdashPtyChatStartupEnvelope(createEmdashPtyChatStartupEnvelope({
      sessionpageProvisionDeps,
      landChatPageFirstTurn,
    }))
    // Dispose host-owned native inference transports whenever stopSession tears down the PTY.
    // A controlled platform restart uses this same boundary: the replacement must not reuse an
    // OpenCode serve that still carries the retiring process-config/token. detachSession does not
    // call this hook, so ordinary detach/hydrate keeps the existing serve/session reuse contract.
    emdash.setEmdashPtySessionpageTeardown(createEmdashPtySessionpageTeardown({ sessionpagePlatformHooks }))
    // TEST-ONLY, env-gated (GUGU_SESSION_TEST_HOOKS=1) — expose the session backend's control-channel entries + the
    // registry binding on the MAIN-process globalThis so a session-page fusion e2e can drive a
    // one-way inject and seed the addressing map through Playwright's app.evaluate (which runs in main).
    // Unset in production → NOT assigned → no product surface / no runtime probe. Exercises the REAL
    // injectEmdashPromptDetached + registry (only the caller is the test, not gugu's own agent.deliver).
    if (process.env.GUGU_SESSION_TEST_HOOKS === '1') {
      installSessionTestHooks({ emdash, createDeviceSessionpageBridge })
    }
    return { bootOwnerWithin, runSessionpageReap, adoptSessionNames }
  }

  function bootSessionHost(emdash: EmdashBridgeModule, actions: ReturnType<typeof installSessionActions>) {
    const { bootOwnerWithin, runSessionpageReap, adoptSessionNames } = actions
    const emdashBoot = emdash.bootEmdashModule(ipcMain)
    void emdashBoot.then(() => { state.desktopClosureBootReady = true; desktopClosureReady.resolve(); state.deviceRuntimeHost?.notifyAuthChanged(); resumeAccountClosureV2() }, error => desktopClosureReady.reject(error))
    watchPlatformCredentialsBoot(emdashBoot)
    // Task names are projected during boot; adopting names (cloud, then the one-time legacy ones) follows it.
    void emdashBoot
      .then(() => { state.adoptCloudSessionNames = adoptSessionNames; return adoptSessionNames() })
      .catch((error: unknown) => createLogger('sessionpage/task-names').error({ error: String(error) }, 'Adopting task names failed'))
    refreshPlatformCredentials()
    syncResourceMonitorPermission(emdashBoot, deviceActionsRuntime)
    watchSessionLifeBoot(emdashBoot)
    // 认回重启前留在 tmux 里的平台会话(#7120):它读 tmux 名与平台票账本,两样都是 boot 里段 2 迁移改的
    // (task-to-session 改 tmux 名、session-naming 改账本键)—— 先读就把旧名下活着的会话判死、删掉它的取票文件。
    // 所以与下面的开机重注册一样排在 boot 之后。只读本机、不等登录;boot 失败也照样跑,终端腿与启动结清都在等它落定。
    void emdashBoot.catch(() => undefined)
      .then(() => restorePlatformRelaySessions({ authProvider: desktopAuthProvider(), liveSessions: liveTmuxSessionIds, bootTasks: emdash.sessionBootTasks }))
      .catch((error: unknown) => createLogger('stable-endpoint').error({ err: error }, '认回重启前的平台会话失败'))
    startSessionBootRoster({
      emdash,
      emdashBoot,
      bootOwnerWithin,
      publish: (rehydration) => {
        state.sessionpageAgentRehydration = rehydration
        startSessionpageAgentRehydration(rehydration)
      },
      kickInboxForAgent,
      log: bootRosterLog,
    })
    // The boot OK line the boot smoke test greps for (@@@2302) is in ./sessionpage-boot-continuation.
    const ready = emdashBoot.then(
      createSessionpageBootContinuation({
        ...continuation,
        SERVER_MODE, emdash, desktopAuthProvider, runSessionpageReap, localDeviceId, bootOwnerWithin, getSessionpageAuth,
        authProvider: () => state.authProvider,
      }),
      (err) => {
        reportBootFailure(err)
        fatalSessionpageBoot(err)
      },
    )
    return { boot: emdashBoot, ready }
  }

  return { installDeliveryAndIdentity, publishSessionOwner, installSessionActions, bootSessionHost }
}
