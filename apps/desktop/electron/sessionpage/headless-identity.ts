import { startNativeConversationInboxHost } from '../session/main/core/sessions/native-conversation-inbox'
// @@@task-shell-port (#5012) — 网页版无头宿主的会话身份接线:浏览器交登录态 → 宿主开账号并绑到会话。
//
// 桌面版里这些活由 electron/main.ts 在十几个融合钩子里做;这里只接「会话有身份」这一层:
//   · 登录态:浏览器按次推送(setAuth),宿主只存最近一份、❌ 不自行刷新(refresh token 轮换会让两边其一失效)。
//   · 会话启动:ACP 注入点与 PTY 钩子先开账号,再接「咕咕自营模型」那一层(见下)。
//   · 壳口委托:agentCard / ensureAgentAddress 作为 rpc `sessionpageIdentity.*` 暴露给浏览器壳。
//   · 身份到位事件:按 sessionpage-identity-contract 的事件定义广播给浏览器(与桌面版同一个定义)。
//   · 自营模型(#5057):composer 下拉的目录通道 + 五个平台钩子 + agent 侧 session_list_models 的
//     目录解析器(同一份实现的两个调用方,❌ 不许只接一口)。实现在 sessionpage-platform-hooks.ts,
//     与桌面主进程共用同一份 —— ❌ 别在这里另写一份。缺了这一层的现象是**静默的**:renderer 那侧
//     catch 掉、分组直接缺席,不弹错,于是「网页版没有自营模型」查不出原因(owner 09-05 实撞)。
// ⚠️ 住在宿主树:它 import 身份供给(有模块级状态:互斥锁 + 监听表),而会话页树不许 import 宿主模块。
//    所以入口 session-host-entry.ts 也在宿主树,方向统一为「宿主 import 引擎」。
// ⚠️ 必须在 Module._load 钩子装好之后**动态** import 本模块:它经 electron/supabase.ts 静态 require('electron')。
import { createRPCController, registerRPCRouter } from '../../src/session/shared/lib/ipc/rpc'
import type { EventDefinition } from '../../src/session/shared/lib/ipc/events'
import {
  sessionpageBirthGroupJoinEvent,
  sessionpageAgentProvisionedEvent,
  type SessionpageIdentityAuth,
  type SessionpageIdentityRpc,
} from '../../src/session/shared/lib/ipc/sessionpage-identity-contract'
import { onSessionpageAgentProvisioned } from './emdash-agent-provisioning'
import { reportAgentSandboxes } from './agent-sandbox-report'
import { onSessionpageBirthGroupJoin, retrySessionpageBirthGroupJoin, sessionpageBirthGroupJoin } from './sessionpage-birth-group-join'
import { createSessionpageIdentityHost, type SessionpageIdentityAuthSnapshot } from './sessionpage-identity-host'
import { createLocalDeviceIdResolver, type DeviceHeartbeatTableClient } from '@gugu/core/cloud/deviceRuntime'
import { makeIdentityClient } from '../supabase'
import { deviceKind } from '../../shared/device-kind'
import { setEmdashIdentityProvisioner, setEmdashMcpInjector } from '../session/main/core/acp/emdash-mcp-injector'
import { startSessionpageAgentArchivalSync } from './sessionpage-agent-archival'
import { emdashSessionpageInventory, onEmdashSessionpageArchivalTrigger } from '../session/main/core/sessions/host-inventory'
import { adoptCloudArchival, rejectOfflineRestore, retryDetachedArchives } from '../session/main/core/sessions/archiveSession'
import { sessionArchivalState } from '../session/main/core/sessions/session-archival'
import { setSessionIdentityHost } from '../session/main/core/sessions/session-identity-host'
import {
  setAccountToolModelsResolver, setCustomModelEffortResolver, setPlatformModelCatalogResolver, setPlatformModelGate,
} from '../session/main/core/agents/platform-model-catalog-hook'
import { setPlatformDraftResolver } from '../session/main/core/pull-requests/draft/platform-draft-hook'
import { createPlatformDraftText } from './platform-draft-text'
import { listAccountToolModels } from './account-tools-ticket'
import { listCustomModelEffortFacts } from '../model-access'
import {
  setEmdashPlatformCheckpoint,
  setEmdashPlatformInjector,
  setEmdashPlatformRelease,
} from '../session/main/core/acp/emdash-platform-injector'
import {
  setEmdashPtySessionpageHook,
  setEmdashPtySessionpageTeardown,
} from '../session/main/core/sessions/impl/emdash-pty-sessionpage-hook'
import {
  applyPlatformToPtyLaunch,
  createSessionpagePlatformHooks,
  type SessionpagePlatformHooks,
} from './sessionpage-platform-hooks'
import { SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, sessionpagePlatformGate } from './sessionpage-platform-catalog'
import { SESSIONPAGE_PLATFORM_RETRY_CHANNEL } from '../../src/session/shared/core/agents/platform-model'
import { clearPlatformIssueBackoff, sweepStalePlatformSettingsFiles } from './sessionpage-platform-model'
import { adoptLegacySessionNames, emdashPrivateFolder, emdashStartToBind, emdashSessionProvisionInput, emdashSessionpageSessionFacts, emdashBirthGroup, emdashBirthExpert, setSessionNamer, setSessionNameOwner } from '../session/main/embedded-boot'
import type { HostIpc } from '../session/main/lib/host-ipc'
import { log } from '../session/main/lib/logger'
import { createLogger } from '../lib/logger'
import { installedOfferedAgents, offeredAgentsInventoried } from '../session/main/core/dependencies/dependency-managers'

/** 浏览器推送的登录态,最近一份即真相。 */
function createSessionpageIdentityAuthStore() {
  let current: SessionpageIdentityAuthSnapshot | null = null
  return {
    set(auth: SessionpageIdentityAuth | null): void {
      if (!auth) {
        current = null
        return
      }
      if (!auth.accessToken || !auth.userId) throw new Error('session-page identity auth requires accessToken and userId')
      current = { accessToken: auth.accessToken, refreshToken: auth.refreshToken ?? '', userId: auth.userId }
    },
    get: async (): Promise<SessionpageIdentityAuthSnapshot | null> => current,
  }
}

function registerHeadlessPlatformIpc(hostIpc: HostIpc, platform: Pick<SessionpagePlatformHooks, 'catalog'>): void {
  // #7103 人点的重试(经别的设备来也一样):这条会话下一次签咕咕额度真去问一次。
  hostIpc.ipcMain.handle(SESSIONPAGE_PLATFORM_RETRY_CHANNEL, (_event: unknown, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('session id is required for a platform retry')
    clearPlatformIssueBackoff(sessionId.trim())
  })
  // composer 下拉「咕咕提供的模型」那一组的数据源。渲染层走通用 invoke,所以这里按同名通道注册。
  hostIpc.ipcMain.handle(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, async (_event: unknown, input: unknown) => {
    const row = (input ?? {}) as { providerId?: unknown; surface?: unknown; sessionId?: unknown }
    if (typeof row.providerId !== 'string') throw new Error('providerId must be a string')
    if (row.surface !== 'acp' && row.surface !== 'tui') {
      throw new Error('surface must be acp or tui')
    }
    return platform.catalog({
      providerId: row.providerId,
      surface: row.surface,
      sessionId: typeof row.sessionId === 'string' ? row.sessionId : null,
    })
  })
}

export function wireHeadlessSessionpageIdentity(hostIpc: HostIpc): { dispose(): void } {
  void sweepStalePlatformSettingsFiles('terminal').catch(error => log.error('Terminal settings sweep failed', error))
  const auth = createSessionpageIdentityAuthStore()
  // 与桌面主进程同一个解析(按 owner 记一次、首次登记心跳);这里没有设备运行时可等。
  const resolveDeviceId = createLocalDeviceIdResolver({
    getAuth: auth.get,
    deviceKind: deviceKind(),
    heartbeatClient: (accessToken) => makeIdentityClient(accessToken) as unknown as DeviceHeartbeatTableClient,
    capabilities: () => {
      const runtimes = installedOfferedAgents()
      return runtimes ? { runtimes } : {}
    },
    // This host registers once and sends no heartbeats: the agents found after that are written as soon as they are.
    runtimesKnown: offeredAgentsInventoried,
    warn: (message) => log.warn(`[session-host] session-page ${message}`),
  })
  const identity = createSessionpageIdentityHost({
    getAuth: auth.get, resolveDeviceId,
    birthGroupOf: (sessionId) => emdashBirthGroup(sessionId),
    birthExpertOf: (sessionId) => emdashBirthExpert(sessionId),
    privateFolderOf: (sessionId) => emdashPrivateFolder(sessionId),
    startToBind: (sessionId) => emdashStartToBind(sessionId),
    sessionFacts: (target, options) => emdashSessionProvisionInput(target, options),
    listSessionFacts: () => emdashSessionpageSessionFacts(),
  })
  setSessionIdentityHost(identity)
  setSessionNamer({
    defaultName: (provider, taken) => identity.defaultSessionName(provider, taken),
    renameBound: (sessionId, agentUserId, name) => identity.renameBound(sessionId, agentUserId, name),
  })
  const nativeInbox = startNativeConversationInboxHost({
    open: async target => (await identity.ensureAgentAddress(target)).chatId, publication: identity.nativePublication,
    failed: error => log.warn('Personal conversation address remains pending', error),
  })
  // 自营模型这一套:与桌面主进程共用的实现,只喂它这个宿主的三样(登录态 / 身份供给 / 文案)。
  // 无头宿主没有 locale store(那是窗口壳的东西),用回退 locale 的目录 —— 这三条话术只在响亮失败时出现。
  // 无头宿主的登录态是浏览器推过来的一份快照,`auth.get` 本来就是现读 —— 这里包成常量口,
  // 与桌面壳共用同一个「取数口」契约(#5092)。
  const headlessAuthProvider = { getAuth: auth.get }
  const platform = createSessionpagePlatformHooks({
    authProvider: () => headlessAuthProvider,
    provisionDeps: identity.provisionDeps,
  })

  // 会话启动即开账号:ACP 与终端都在 session-life 的 identity 阶段经这一个 provisioner 开,只落身份、不改启动参数。
  // 供给失败按 fail-loud 抛出 —— 一条没有身份的会话在网页版就是一条坏会话(owner 定的产品预期:每个会话都是一个 agent)。
  setEmdashIdentityProvisioner(request => identity.provisionSessionStart({ surface: 'acp', ...request }))
  reportAgentSandboxes(identity.provisionDeps)
  setEmdashMcpInjector(async () => ({ mcpServers: [] }))
  setEmdashPtySessionpageHook(async (info) => {
    // 选了咕咕自营模型 ⇒ 把中转声明叠到启动参数上;没选 ⇒ 返回 null,启动参数与从前逐字相同。
    // 这里没有桌面壳那个 provider hook(sidecar/投递登记那一层),所以走「无 override」的那条分支。
    const { platform: resolved } = await platform.ptyPlatform(info)
    return applyPlatformToPtyLaunch(info, resolved)
  })
  setEmdashPtySessionpageTeardown(async (sessionId) => {
    // 会话真的结束 ⇒ 结清这条会话握着的平台令牌。不撤销就一直在网关上占额度,直到 TTL 到期。
    await platform.release(sessionId)
  })
  setEmdashPlatformInjector((info) => platform.acpInjector(info),
    async (info) => (await platform.acpPlatformModel(info)).accessSessionId)
  setEmdashPlatformRelease((sessionId, expectedAccessSessionId) =>
    platform.release(sessionId, expectedAccessSessionId))
  setEmdashPlatformCheckpoint((sessionId) => platform.checkpoint(sessionId))
  // @@@4972 agent 自己用 `session_list_models` 查到的那一组。装进去的**就是**下面 composer 那条
  // 通道调的同一份实现 —— 只接下拉不接这一口,会让「用户看得到、agent 查不到」在网页版变成常态。
  setPlatformModelCatalogResolver((query) => platform.listModels(query))
  setPlatformDraftResolver(createPlatformDraftText(() => headlessAuthProvider))
  setCustomModelEffortResolver((ids) => listCustomModelEffortFacts(headlessAuthProvider, ids))
  setAccountToolModelsResolver((modalities) => listAccountToolModels(headlessAuthProvider, modalities))
  setPlatformModelGate((query) => sessionpagePlatformGate({ ...query, authProvider: headlessAuthProvider }))

  const broadcast = <T>(definition: EventDefinition<T>, data: T): void => {
    hostIpc.broadcast(definition.name, data)
  }
  const unsubscribeProvisioned = onSessionpageAgentProvisioned((event) => {
    // 浏览器那头按事件定义认领(键叫 conversationId),❌ 原样转主进程这份事件(它叫 sessionId)。
    broadcast(sessionpageAgentProvisionedEvent, {
      conversationId: event.sessionId,
      agentUserId: event.agentUserId,
      displayName: event.displayName,
    })
  })

  const unsubscribeBirthGroupJoin = onSessionpageBirthGroupJoin(({ sessionId, join }) => {
    broadcast(sessionpageBirthGroupJoinEvent, { conversationId: sessionId, join })
  })

  let archival: ReturnType<typeof startSessionpageAgentArchivalSync> | undefined
  const controller = createRPCController<SessionpageIdentityRpc>({
    setAuth: async (next) => {
      auth.set(next)
      archival?.stop()
      archival = next ? startSessionpageAgentArchivalSync({
        getAuth: auth.get, resolveDeviceId, inventory: emdashSessionpageInventory,
        liveState: sessionArchivalState, retryDetachedArchives, rejectOfflineRestore, adoptCloud: adoptCloudArchival, subscribe: onEmdashSessionpageArchivalTrigger,
      }) : undefined
      identity.restoreRetained = (state, commit) => archival ? archival.sync.restoreRetained(state, commit) : commit()
      await setSessionNameOwner(next?.userId ?? null)
      // The browser pushes auth when it reconnects: names renamed meanwhile are published now.
      if (next) await identity.publishPendingNames()
      if (next) await identity.adoptCloudNames()
      // Once, after the cloud names: a legacy task's old title names its default-named identity (0043).
      if (next) await adoptLegacySessionNames()
      log.info('[session-host] identity auth ' + (next ? `set for ${next.userId}` : 'cleared'))
    },
    agentCard: (sessionId) => identity.agentCard(sessionId),
    agentNames: () => identity.agentNames(),
    sessionPeers: (...args) => identity.sessionPeers(...args),
    ensureAgentAddress: (input) => identity.ensureAgentAddress(input),
    birthGroupJoin: async (sessionId) => {
      const current = await auth.get()
      return current ? sessionpageBirthGroupJoin(sessionId, process.env, current.userId) : null
    },
    retryBirthGroupJoin: async (sessionId) => {
      const current = await auth.get()
      if (!current) throw new Error('Sign in to retry joining the group')
      return retrySessionpageBirthGroupJoin(sessionId, process.env, current, createLogger('sessionpage/provision'))
    },
  })
  registerRPCRouter({ sessionpageIdentity: controller }, hostIpc.ipcMain)
  registerHeadlessPlatformIpc(hostIpc, platform)

  return {
    dispose() {
      archival?.stop()
      nativeInbox.dispose()
      setSessionNamer(null)
      unsubscribeProvisioned()
      unsubscribeBirthGroupJoin()
      setSessionIdentityHost(null)
      setEmdashMcpInjector(null)
      setEmdashIdentityProvisioner(null)
      setEmdashPtySessionpageHook(null)
      setEmdashPtySessionpageTeardown(null)
      setEmdashPlatformInjector(null)
      setEmdashPlatformRelease(null)
      setEmdashPlatformCheckpoint(null)
      setPlatformModelCatalogResolver(null)
      setPlatformDraftResolver(null)
      setCustomModelEffortResolver(null)
      setAccountToolModelsResolver(null)
      setPlatformModelGate(null)
    },
  }
}
