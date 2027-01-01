import { app, ipcMain, type BrowserWindow } from 'electron'
import type { DeviceRuntimeHost, RuntimeAuthProvider } from '@gugu/core'
import type { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import { createLogger } from './lib/logger'
import { agentStatusFeedEvent, SESSION_SHELL_CHANNELS } from '../src/session/shared/lib/ipc/shell-port'
import { createLocalSessionsOfAgents, createRemoteCaller, createResolvePrefixes, createSenderBinding, createSessionMessageRouter, createUnifiedSessionMessage } from './session-message-routing'
import { createLocalSessionActionDispatcher } from './local-session-actions'
import { postAskCard } from './sessionpage/question-card'
import { installCrossMachineSessionHost, installOtherMachines } from './cross-machine-host'
import { installDirectMachines } from './server/direct-machine-host'
import { installLocalSessionLiveHooks, subscribeToLocalSessionStatus } from './sessionpage/desktop-delivery-lifecycle'
import { installSessionLifeSourceHost } from './sessionpage/life-source-host'
import { installDesktopPasswordVaultHost } from './password-vault/desktop-host-wiring'
import { startSessionpageAgentArchivalSync } from './sessionpage/sessionpage-agent-archival'
import { installDesktopSessionIdentity, startNativeInbox, startSessionIdentityPublication } from './sessionpage/desktop-identity-boot'
import { createDesktopOwnerConnectionRuntime } from './sessionpage/desktop-owner-connections'
import { installDesktopProjectHost } from './sessionpage/desktop-project-host'
import { provisionSessionpageAgentForSession, setSessionpageAgentCardRevoker } from './sessionpage/emdash-agent-provisioning'
import { reportAgentSandboxes } from './sessionpage/agent-sandbox-report'
import { installSessionpagePlatformRecovery } from './sessionpage-platform-boot'
import { createDesktopSessionTuiHostContext, createEmdashPtyChatStartupEnvelope, createEmdashPtySessionpageHook, createEmdashPtySessionpageTeardown, createLandChatPageFirstTurn, createSessionpagePtyHook } from './sessionpage-pty-start'
import { createHostLocalSessionSource } from './sessionpage/local-session-source'
import { createSessionMcpStartupHooks } from './sessionpage/mcp-ready-gate'
import { createSessionpageMcpInjector } from './sessionpage-mcp-injector'
import { listCustomModelEffortFacts } from './model-access'
import { listAccountToolModels } from './sessionpage/account-tools-ticket'
import { sessionpagePlatformGate } from './sessionpage/sessionpage-platform-catalog'
import { createPlatformDraftText } from './sessionpage/platform-draft-text'
import { installSessionTestHooks } from './session-test-hooks'
import { syncResourceMonitorPermission } from './sessionpage/resource-monitor-host'
import { loadCustomModels } from './sessionpage/host-api/platform-models'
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
  readonly tunnelMachines: Parameters<typeof installDirectMachines>[0]['tunnelMachines']
  readonly emdashBridge: EmdashBridgeModule | null
  readonly isQuitting: boolean
  sessionpagePlatformRecovery: SessionpagePlatformRecoveryCoordinator | null
  sessionpagePlatformRecoveryHooks: SessionpagePlatformHooks | null
  desktopClosureBootReady: boolean
  watchOwnerConnections: (() => void) | null
  notifyNativePublicationIdentityChanged: (() => void) | null
  notifyNativePublicationAuthRefreshed: (() => void) | null
  adoptCloudSessionNames: (() => Promise<void>) | null
  reconcileSessionpagePlatformOnResume: (() => Promise<void>) | null
  sessionpageArchival: ReturnType<typeof startSessionpageAgentArchivalSync> | undefined
  sessionpageLocalSessionSource: HostLocalSessionSource | null
  sessionpageAgentRehydration: Promise<void>
}

interface SessionReadyDeps extends Pick<LocalSessionActionDispatcherDeps,
  'crossMachine' | 'deviceActionCaller' | 'deviceActionsRuntime' | 'getSessionpageLocalDelivery' | 'localSessionPeers'> {
  state: SessionReadyState
  accountId: Account['accountId']
  readAuth: Account['auth']
  desktopAuthProvider: Account['provider']
  getSessionpageAuth: Account['sessionpageAuth']
  localDeviceId: Identity['localDeviceId']
  sshMachineStore: Parameters<typeof installDirectMachines>[0]['sshMachineStore']
  onSessionpageSessionLive: Parameters<typeof installLocalSessionLiveHooks>[1]
  setLocalSessionActionDispatcher: ReturnType<typeof createLocalSessionActionPort>['set']
  ensureSessionpageSessionReady: Parameters<typeof installCrossMachineSessionHost>[0]['ensureSessionpageSessionReady']
  kickInboxForAgent: Parameters<typeof subscribeToLocalSessionStatus>[1]
  settleSessionLifeSources: Parameters<typeof installSessionLifeSourceHost>[1]
  desktopClosureHost: () => { isSealed(owner: string): Promise<boolean> }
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
    'emdash' | 'authProvider' | 'getSessionpageAuth'>
}

export function createSessionpageReadyStages(deps: SessionReadyDeps) {
  const {
    state, accountId, readAuth, desktopAuthProvider, getSessionpageAuth, localDeviceId, sshMachineStore,
    getSessionpageLocalDelivery, onSessionpageSessionLive, crossMachine, localSessionPeers, deviceActionCaller,
    deviceActionsRuntime, setLocalSessionActionDispatcher, ensureSessionpageSessionReady, kickInboxForAgent,
    settleSessionLifeSources, desktopClosureHost, appPresence, notifyPasswordVault, tellRenamedAgentsSession,
    notifyAgentRenamed, revokeAgentCards, getLocalDeviceSelfSnapshot, envelopeSenderIdentities, handleShellChannel,
    integrationMcp, currentAppGatewayHost, appActionsFor, runLocalSessionAction, sessionSocialBridge,
    loadEmdashBridge, autonomyDebugLogger, createDeviceSessionpageBridge, desktopClosureReady, resumeAccountClosureV2,
    watchPlatformCredentialsBoot, refreshPlatformCredentials, watchSessionLifeBoot, liveTmuxSessionIds,
    startSessionpageAgentRehydration, fatalSessionpageBoot, reportMissingProject, bootRosterLog, reportBootFailure, continuation,
  } = deps

  /**
   * The password vault of the person at this computer: with a session host here, as part of it; with accounts in their
   * own processes, the window keeps it for the account it shows and each account's process asks it over its link.
   */
  function installPasswordVault(emdash: EmdashBridgeModule) {
    installDesktopPasswordVaultHost({
      emdash,
      getSessionpageAuth,
      localDeviceId,
      crossMachine,
      crossMachineRequester: () => state.crossMachineRequester,
      mainWindow: () => state.mainWindow,
      desktopClosureBootReady: () => state.desktopClosureBootReady,
      isAccountSealed: (owner) => desktopClosureHost().isSealed(owner),
      deviceActionsRuntime,
      appPresence,
      notify: notifyPasswordVault,
    })
  }

  function installWindowServices(emdash: EmdashBridgeModule) {
    installOtherMachines({ emdash, readAuth, crossMachine })
    installDirectMachines({ emdash, sshMachineStore, desktopAuthProvider, tunnelMachines: state.tunnelMachines })
    installPasswordVault(emdash)
    // Closing an account needs no session host here: the accounts' own processes hold the sessions.
    state.desktopClosureBootReady = true
    desktopClosureReady.resolve()
    resumeAccountClosureV2()
  }

  function installDeliveryAndIdentity(emdash: EmdashBridgeModule) {
    const localDelivery = getSessionpageLocalDelivery()
    installLocalSessionLiveHooks(emdash, onSessionpageSessionLive)
    const bootOwnerWithin = async () => state.serverAuth!.signedInUserId() // only a server hosts sessions, and it holds its sign-in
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
    emdash.setAskCardPoster(async (ask, remember) => {
      const auth = await readAuth()
      if (!auth) return
      const machine = await crossMachine().thisDevice()
      const { guguAgentUserId: agentUserId } = await senderBinding({ sessionId: ask.sessionId }, auth.userId)
      const caller = { sessionId: ask.sessionId, agentUserId, deviceId: machine.deviceId, deviceLabel: machine.label }
      await postAskCard({ auth, caller, ask, currentSource: emdash.readCurrentActivitySource, remember })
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
    installDirectMachines({ emdash, sshMachineStore, desktopAuthProvider, tunnelMachines: state.tunnelMachines })
    // This process has no window of its own: the window that shows the account hears it over the local link.
    subscribeToLocalSessionStatus((change) => emdash.emitSessionHostEvent(agentStatusFeedEvent, change), kickInboxForAgent)
    installSessionLifeSourceHost(emdash, settleSessionLifeSources, async (from, spawnerId, text, delivery) => {
      if (delivery) {
        await emdash.runSessionAction(from, { action: 'message', session_ids: [spawnerId], text, delivery })
        return
      }
      const auth = await readAuth()
      if (!auth?.accessToken) throw new Error('not signed in')
      await unifiedSessionMessage(auth, from as Parameters<typeof unifiedSessionMessage>[1], { action: 'message', to: [`session:${spawnerId}`], text }, new AbortController().signal)
    })
    // @@@sessionpage TASKPAGE-FUSION — re-map every persisted session-page agent binding at boot so it stays
    // addressable BEFORE its session-page session reopens: a deliver to a mapped-but-not-live agent becomes
    // ordered local debt instead of silently passing through to a gugu-native engine spawn.
    installPasswordVault(emdash)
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
    // The device runtime sees to the change of account: a page waiting for it has it looked at now.
    emdash.onAnotherAccountShown(() => state.deviceRuntimeHost?.notifyAuthChanged())
    return emdash.setSessionNameOwner(accountId())
  }

  function installSessionActions(emdash: EmdashBridgeModule, identity: ReturnType<typeof installDeliveryAndIdentity>) {
    const { bootOwnerWithin, sessionpageIdentityHost, sessionpageIdentityDeps } = identity
    const { adoptSessionNames } = startSessionIdentityPublication(emdash, sessionpageIdentityHost)
    const ownerConnections = createDesktopOwnerConnectionRuntime({
      emdash, getSessionpageAuth, getDeviceRuntimeHost: () => state.deviceRuntimeHost, localDeviceId,
    })
    state.watchOwnerConnections = ownerConnections.watch
    emdash.connectionLocal.setOwnerConnectionControl(ownerConnections)
    app.once('will-quit', () => { sessionDatabaseReaders?.stop(); ownerConnections.dispose() })
    // 退役助理的项目登记清理(desktop-project-host)。
    installDesktopProjectHost({ emdash, getSessionpageAuth, localDeviceId })
    setSessionpageAgentCardRevoker(revokeAgentCards)
    const { sessionpagePlatformHooks, reconcile } = installSessionpagePlatformRecovery({
      emdash,
      // Both the runtime auth and PTY provisioning arrive later.
      authProvider: () => state.authProvider,
      provisionDeps: sessionpageIdentityDeps,
      sessionpagePlatformRecovery: () => state.sessionpagePlatformRecovery,
      sessionpagePlatformRecoveryHooks: () => state.sessionpagePlatformRecoveryHooks,
      setHooks: (hooks) => { state.sessionpagePlatformRecoveryHooks = hooks },
      setRecovery: (recovery) => { state.sessionpagePlatformRecovery = recovery },
      loadEmdashBridge,
      getSessionpageLocalDelivery,
    })
    state.reconcileSessionpagePlatformOnResume = reconcile
    const landChatPageFirstTurn = createLandChatPageFirstTurn({
      getSessionpageAuth,
      localDeviceId,
      privateFolderOf: (sessionId) => emdash.emdashPrivateFolder(sessionId),
      getLocalDeviceSelfSnapshot,
      envelopeSenderIdentities,
    })
    ipcMain.removeHandler(SESSION_SHELL_CHANNELS.ensureAgentAddress)
    handleShellChannel(SESSION_SHELL_CHANNELS.ensureAgentAddress, (_event, input: unknown) =>
      sessionpageIdentityHost.ensureAgentAddress(input as Parameters<typeof sessionpageIdentityHost.ensureAgentAddress>[0]),
    )
    if (!state.isQuitting) {
      const sessionpageLocalSessionSource = createHostLocalSessionSource(app.getPath('userData'))
      state.sessionpageLocalSessionSource = sessionpageLocalSessionSource
      emdash.setEmdashLocalSessionSource(sessionpageLocalSessionSource)
    }
    // 运行时分叉(侧边聊天)递自己的 view id + 来源会话:它没有会话页身份,provisioning 据此
    // 返回 null,归属与绑定一格都不动(见 SessionpageSessionInfo.sourceConversationId)。
    // spec agent-provisioning:显式命名过的会话用那个名字开户;缺席才落到「<引擎 label> <序号>」。
    emdash.setEmdashIdentityProvisioner(request =>
      provisionSessionpageAgentForSession({ surface: 'acp', ...request }, sessionpageIdentityDeps))
    reportAgentSandboxes(sessionpageIdentityDeps)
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
    emdash.setPlatformDraftResolver(createPlatformDraftText(desktopAuthProvider))
    emdash.setCustomModelEffortResolver((ids) => listCustomModelEffortFacts(desktopAuthProvider(), ids))
    emdash.setAccountToolModelsResolver((modalities) => listAccountToolModels(desktopAuthProvider(), modalities))
    // 同一道门的答案随 `agents.modelCatalog` 回给 composer;账号口与上面那条 IPC 同一个(现取,❌ 早到的一问落成 null)。
    emdash.setPlatformModelGate((query) => sessionpagePlatformGate({ ...query, authProvider: desktopAuthProvider() }))

    // @@@2503 平台额度注入器(Chat UI / ACP 侧)—— pty 钩子的孪生。结构刻意与它一致:先按契约判这一格
    // 能不能注入,再决定复用还是重签。Claude 走会话 `_meta`;Codex/OpenCode 走会话私有适配器的 spawn env。
    emdash.setEmdashPlatformInjector((info) => sessionpagePlatformHooks.acpInjector(info),
      async (info) => (await sessionpagePlatformHooks.acpPlatformModel(info)).accessSessionId)
    // @@@2503 会话结束 / ACP 运行时消失 → 结清令牌并删掉那份带令牌的 0600 settings 文档。
    // conversationId 为 null = 运行时整个没了,把 Chat UI 这一批全结清(终端会话那批的进程还活着,
    // 一起撤会把它们打成每轮 401)。
    emdash.setEmdashPlatformRelease((sessionId, expectedAccessSessionId) =>
      sessionpagePlatformHooks.release(sessionId, expectedAccessSessionId))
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
    // 信封只读这次启动 identity 阶段落下的绑定(`readSessionpageAgentBinding`),不再自己开身份。
    emdash.setEmdashPtyChatStartupEnvelope(createEmdashPtyChatStartupEnvelope({
      sessionpageProvisionDeps,
      landChatPageFirstTurn,
    }))
    // Dispose host-owned native inference transports whenever stopSession tears down the PTY.
    // A controlled platform restart uses this same boundary: the replacement must not reuse an
    // OpenCode-family serve that still carries the retiring process-config/token. detachSession does not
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
    return { bootOwnerWithin, adoptSessionNames, sessionpageIdentityHost }
  }

  // Started once the boot migrated the session database (bootSessionHost); stopped at quit before the owner connections.
  let sessionDatabaseReaders: { stop(): void } | null = null

  function startSessionDatabaseReaders(emdash: EmdashBridgeModule, sessionpageIdentityHost: ReturnType<typeof installDesktopSessionIdentity>) {
    const sessionpageArchival = startSessionpageAgentArchivalSync({ getAuth: getSessionpageAuth, resolveDeviceId: localDeviceId,
      retryDetachedArchives: emdash.retryDetachedArchives, rejectOfflineRestore: emdash.rejectOfflineRestore, adoptCloud: emdash.adoptCloudArchival,
      liveState: id => emdash.emdashSessionArchivalState(id),
      inventory: () => emdash.emdashSessionpageInventory(), subscribe: listener => emdash.onEmdashSessionpageArchivalTrigger(listener) })
    state.sessionpageArchival = sessionpageArchival
    sessionpageIdentityHost.restoreRetained = (next, commit) => sessionpageArchival.sync.restoreRetained(next, commit)
    const nativeInbox = startNativeInbox(emdash, sessionpageIdentityHost)
    state.notifyNativePublicationIdentityChanged = nativeInbox.identityChanged
    state.notifyNativePublicationAuthRefreshed = nativeInbox.authRefreshed
    sessionDatabaseReaders = { stop: () => { sessionpageArchival.stop(); nativeInbox.dispose() } }
  }

  function bootSessionHost(emdash: EmdashBridgeModule, actions: ReturnType<typeof installSessionActions>) {
    const { bootOwnerWithin, adoptSessionNames, sessionpageIdentityHost } = actions
    const emdashBoot = emdash.bootEmdashModule(ipcMain)
    // The boot migrates the session database; what reads it starts after, as on the web host (session-host-boot.ts).
    // A failed boot starts neither: `ready` below reports the failure.
    void emdashBoot.then(() => startSessionDatabaseReaders(emdash, sessionpageIdentityHost), () => undefined)
    void emdashBoot.then(() => { state.desktopClosureBootReady = true; desktopClosureReady.resolve(); state.deviceRuntimeHost?.notifyAuthChanged(); resumeAccountClosureV2() }, error => desktopClosureReady.reject(error))
    watchPlatformCredentialsBoot(emdashBoot)
    // Task names are projected during boot; adopting names (cloud, then the one-time legacy ones) follows it.
    // @@@task-name-adopt — names are adopted at boot, on an account token change and when one of my agents changed on
    // another device (@@@owned-agents-changed).
    void emdashBoot
      .then(() => {
        // The same news brings a rename and an archive made elsewhere.
        state.adoptCloudSessionNames = () => { state.sessionpageArchival?.adopt(); return adoptSessionNames() }
        return adoptSessionNames()
      })
      .catch((error: unknown) => createLogger('sessionpage/task-names').error({ error: String(error) }, 'Adopting task names failed'))
    refreshPlatformCredentials()
    syncResourceMonitorPermission(emdashBoot, deviceActionsRuntime)
    watchSessionLifeBoot(emdashBoot)
    // 认回重启前留在 tmux 里的平台会话(#7120):它读 tmux 名与平台票账本,两样都是 boot 里段 2 迁移改的
    // (task-to-session 改 tmux 名、session-naming 改账本键)—— 先读就把旧名下活着的会话判死、删掉它的取票文件。
    // 所以与下面的开机重注册一样排在 boot 之后。只读本机、不等登录;boot 失败也照样跑,终端腿与启动结清都在等它落定。
    void emdashBoot.catch(() => undefined)
      .then(() => restorePlatformRelaySessions({
        authProvider: desktopAuthProvider(), liveSessions: liveTmuxSessionIds, bootTasks: emdash.sessionBootTasks,
      }))
      .catch((error: unknown) => createLogger('stable-endpoint').error({ err: error }, '认回重启前的平台会话失败'))
    // The same for sessions on the user's own models: after boot, because every request reads the database.
    void emdashBoot.then(loadCustomModels).then(({ restoreCustomModelRoutes }) => restoreCustomModelRoutes())
      .catch((error: unknown) => createLogger('stable-endpoint').error({ err: error }, 'Custom model address not restored'))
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
        emdash, getSessionpageAuth,
        authProvider: () => state.authProvider,
      }),
      (err) => {
        reportBootFailure(err)
        fatalSessionpageBoot(err)
      },
    )
    return { boot: emdashBoot, ready }
  }

  return { installWindowServices, installDeliveryAndIdentity, publishSessionOwner, installSessionActions, bootSessionHost }
}
