import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { ipcMain } from 'electron'
import type { DeviceRuntimeHost, DeviceRuntimeIdentityClient, RuntimeAuth, RuntimeAuthProvider } from '@gugu/core'
import { createDeviceCommandHoldingResolver } from '@gugu/core/local/agent/deviceCommandRuntime'
import type { EventDefinition } from '../src/session/shared/lib/ipc/events'
import { AGENT_CONTEXT_CHANNEL, AGENT_HOLDING_CHANNEL, OPEN_AGENT_FILE_CHANNEL, SESSION_SHELL_CHANNELS, agentNamesFromPeers } from '../src/session/shared/lib/ipc/shell-port'
import type { FeedbackContext } from '../shared/feedback-attachments'
import { MAIN_UI_EVENTS } from '../shared/main-ui-events'
import { hostCopy } from './host-locale-store'
import { requiredSessionpageAgentId, requiredSessionpageFilePath } from './ipc-args'
import { createLogger } from './lib/logger'
import { agentStatusFeed } from './sessionpage/agent-status-feed'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import { reportFatalBoot, type FatalBootDeps } from './sessionpage/fatal-boot'
import { resolveSessionpageAgentCard } from './sessionpage/sessionpage-agent-card'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage/sessionpage-agent-identity'
import { readSessionpageOpenTarget } from './sessionpage/sessionpage-agent-mapping'
import { retrySessionpageBirthGroupJoin, sessionpageBirthGroupJoin } from './sessionpage/sessionpage-birth-group-join'
import { clearPlatformIssueBackoff } from './sessionpage/sessionpage-platform-model'
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import { guguAgentUserIdForSession } from './sessionpage/sessionpage-session-agent'
import { makeIdentityClient } from './supabase'

// The session-page channels main.ts registers at load time, moved out of main.ts unchanged. main.ts calls each
// function at the place the registrations used to be, so the registration order is the same.

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/** Preserve shell registration for device sessions: Electron does not expose its handler table. */
export function createShellChannelRegistry() {
  const remoteShellHandlers = new Map<string, Parameters<typeof ipcMain.handle>[1]>()
  function handleShellChannel(channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void {
    ipcMain.handle(channel, handler)
    remoteShellHandlers.set(channel, handler)
  }
  return { remoteShellHandlers, handleShellChannel }
}

/** What the session-page shell channels use from main.ts. */
interface SessionpageShellIpcDeps {
  /** main.ts's wrapper around `ipcMain.handle` that also serves the channel to other computers' device sessions. */
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
  fatalBootDeps: FatalBootDeps
  /** Getter: a main.ts `let`, assigned after registration (server sign-in, `desktopAuthProvider()`). */
  authProvider: () => RuntimeAuthProvider | null
  loadEmdashBridge: () => EmdashBridgeModule | null
  localSessionPeers: (emdash: EmdashBridgeModule, auth: RuntimeAuth, sessionId?: string) => Promise<LocalSessionPeer[]>
  sendUiEvent: <T>(event: EventDefinition<T>, ...payload: T extends void ? [] : [T]) => void
}

/** The session-page shell channels: roster, agent card, birth group, share and feedback. */
export function registerSessionpageShellIpcHandlers(deps: SessionpageShellIpcDeps): void {
  const { handleShellChannel, fatalBootDeps, authProvider, loadEmdashBridge, localSessionPeers, sendUiEvent } = deps
  ipcMain.handle(SESSION_SHELL_CHANNELS.fatalBoot, (event, message: unknown) => {
    reportFatalBoot(event, message, fatalBootDeps)
  })

  // This machine's rows of the canonical roster (same resolver as session_peers). The renderer adds the
  // other machines' rows from the session directory and never invents a mapping.
  handleShellChannel(SESSION_SHELL_CHANNELS.sessionPeers, async (_event, sessionId?: string) => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) throw new Error('任务页本机会话名册不可用：未登录')
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('任务页运行时不可用')
    return localSessionPeers(emdash, auth, sessionId)
  })

  // @@@sessionpage TASKPAGE-FUSION 分享 — 会话页头部的分享入口需要两件事,都在这:
  //  1) `sessionpage:agent-card`:当前**会话**绑定的是哪个 agent(名字用于按钮提示;null → 入口置灰,❌ 死按钮)。
  //  2) `sessionpage:share-agent`:请 gugu 渲染层打开它**已有的** SharePosterDialog(contact QR 名片)。分享 UI
  //     不在会话页后端重造,也不由 main 拼装 —— main 只转达「分享这个 agent」,渲染层用自己的通讯录数据
  //     (咕咕号 / 头像)出卡片,单一数据源。
  // 两条都按 conversationId 查:一个 task 里 N 条会话 N 个 agent,按 task 查没有确定答案(见 sessionpage-agent-card.ts)。
  handleShellChannel(SESSION_SHELL_CHANNELS.agentCard, async (_event, sessionId: unknown) => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) return null
    return resolveSessionpageAgentCard(
      String(sessionId ?? ''),
      process.env,
      auth.userId,
      (agentUserIds) => loadSessionpageCanonicalAgentIdentities(auth, agentUserIds),
    )
  })
  handleShellChannel(SESSION_SHELL_CHANNELS.birthGroupJoin, async (_event, sessionId: unknown) => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) return null
    return sessionpageBirthGroupJoin(String(sessionId ?? ''), process.env, auth.userId)
  })
  handleShellChannel(SESSION_SHELL_CHANNELS.retryBirthGroupJoin, async (_event, sessionId: unknown) => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) throw new Error('Sign in to retry joining the group')
    return retrySessionpageBirthGroupJoin(String(sessionId ?? ''), process.env,
      { accessToken: auth.accessToken, userId: auth.userId }, createLogger('sessionpage/provision'))
  })
  // 侧栏逐行 hover 要说「这一行是谁」(#5818):就是本机名册(session_peers)那一份的投影,名字同样取自
  // identity.users.display_name。
  handleShellChannel(SESSION_SHELL_CHANNELS.agentNames, async () => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) return []
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('任务页运行时不可用')
    return agentNamesFromPeers(await localSessionPeers(emdash, auth))
  })
  ipcMain.handle(SESSION_SHELL_CHANNELS.shareAgent, async (_event, sessionId: unknown, remoteCard?: unknown) => {
    const auth = await authProvider()?.getAuth()
    if (!auth?.accessToken || !auth.userId) {
      sendUiEvent(MAIN_UI_EVENTS.sessionpageShareAgentUnavailable, hostCopy().hostErrors.shareAgentUnavailable)
      return false
    }
    // #6264 会话在别的机器上:名片由那台机器答过了(绑定记在那台机器上),这里只负责画;null = 那台机器说它还没有身份。
    const card = remoteCard !== undefined ? (remoteCard as Awaited<ReturnType<typeof resolveSessionpageAgentCard>>) : await resolveSessionpageAgentCard(
      String(sessionId ?? ''),
      process.env,
      auth.userId,
      (agentUserIds) => loadSessionpageCanonicalAgentIdentities(auth, agentUserIds),
    )
    if (!card) {
      // 点了必须有反应:说明为什么不能分享,而不是一个点下去毫无动静的入口(实机反馈「点击没反应」)。
      sendUiEvent(MAIN_UI_EVENTS.sessionpageShareAgentUnavailable, hostCopy().hostErrors.shareAgentUnavailable)
      return false
    }
    // 分享浮层里要摆会话 id(#6093),而名片本身是「会话 → agent」的答案,不带问题那一半 —— 这里补上。
    sendUiEvent(MAIN_UI_EVENTS.sessionpageShareAgent, { ...card, sessionId: String(sessionId ?? '') })
    return true
  })

  // 会话页里的「报障」入口(出错那一轮的「报告问题」、命令面板、GitHub 登录弹窗的 Having trouble)。会话页侧不自建
  // 反馈通路,main 只转达(连同那一轮的 id),由渲染层打开那一个问题反馈。
  ipcMain.handle(SESSION_SHELL_CHANNELS.openFeedback, async (_event, context?: FeedbackContext) => {
    if (!await capabilityOffered('feedback')) return false
    sendUiEvent(MAIN_UI_EVENTS.sessionpageOpenFeedback, context ?? {})
    return true
  })
}

/** What the session-page agent channels and the agent status feed use from main.ts. */
interface SessionpageAgentIpcDeps {
  loadEmdashBridge: () => EmdashBridgeModule | null
  ensureSessionpageSessionReady: (
    sessionId: string,
    trigger: string,
  ) => Promise<{ status: 'ready' } | { status: 'failed'; error: string }>
  /** Getter: a main.ts `let`, assigned after registration. */
  sessionpagePlatformRecovery: () => SessionpagePlatformRecoveryCoordinator | null
  kickInboxForAgent: (agentUserId: string, trigger: string) => void
  localDeviceId: () => Promise<string | null>
  /** Getter: a main.ts `let`, assigned when the device runtime host starts. */
  deviceRuntimeHost: () => DeviceRuntimeHost | null
  readAuth: () => Promise<RuntimeAuth | null>
  /** The window's account log said one of my agents changed (@@@owned-agents-changed). */
  ownedAgentsChanged: () => Promise<void>
  /** main.ts's wrapper around `ipcMain.handle` that also serves the channel to other computers' device sessions. */
  handleShellChannel: (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => void
  /**
   * Accounts in their own processes: the account's process holds the sessions, the device runtime and its instance
   * lease, so it answers the channels about them (an agent's session, its files, whether it is held) over the local
   * link. Null: this process holds them itself.
   */
  askAccountProcess: ((channel: string, args: unknown[]) => Promise<unknown>) | null
}

/** Session readiness, platform recovery retry, the agent status feed and opening an agent's file. */
export function registerSessionpageAgentIpcHandlers(deps: SessionpageAgentIpcDeps): void {
  const {
    loadEmdashBridge,
    ensureSessionpageSessionReady,
    sessionpagePlatformRecovery,
    kickInboxForAgent,
    localDeviceId,
    deviceRuntimeHost,
    readAuth,
    ownedAgentsChanged,
  } = deps
  ipcMain.handle('sessionpage:owned-agents-changed', (_event, change?: unknown) => {
    if (change === 'removed') deviceRuntimeHost()?.notifyAgentRemoval()
    return ownedAgentsChanged()
  })
  deps.handleShellChannel(AGENT_CONTEXT_CHANNEL, async (_event, agentUserId: unknown) => {
    if (deps.askAccountProcess) return deps.askAccountProcess(AGENT_CONTEXT_CHANNEL, [agentUserId])
    const target = await readSessionpageOpenTarget(requiredSessionpageAgentId(agentUserId))
    if (!target) return null
    const emdash = loadEmdashBridge()
    // 这里只答「映射到哪条会话」与平台恢复;这个 agent 的状态与审阅门 / 阻塞走按 agent 的流(agent-status-feed),
    // ❌ 在这里再读一遍 —— 同一件事两条通道就会给出两个答案。
    // `view` = 这条会话现在以哪种展示开(编程 / 通用):私聊头部的模式按钮把它排前、写「使用中」(#7167)。
    if (!emdash) return { ...target, view: null, platformRecovery: null, projectionError: hostCopy().hostErrors.sessionRuntimeUnavailable }
    try {
      const view = await emdash.emdashSessionView(target)
      return {
        ...target,
        view,
        platformRecovery: sessionpagePlatformRecovery()?.stateFor(target.sessionId) ?? null,
        projectionError: view !== null ? null : hostCopy().hostErrors.linkedSessionMissing,
      }
    } catch (error) {
      return {
        ...target,
        view: null,
        platformRecovery: null,
        projectionError: error instanceof Error ? error.message : String(error),
      }
    }
  })

  ipcMain.handle('sessionpage:ensure-session-ready', async (_event, agentUserId: unknown) => {
    const target = await readSessionpageOpenTarget(requiredSessionpageAgentId(agentUserId))
    return target ? ensureSessionpageSessionReady(target.sessionId, 'chat-send') : { status: 'ready' as const }
  })

  ipcMain.handle('sessionpage:retry-platform-recovery', async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('session id is required for platform recovery retry')
    }
    const normalized = sessionId.trim()
    clearPlatformIssueBackoff(normalized)
    const result = await (sessionpagePlatformRecovery()?.retry(normalized)
      ?? Promise.resolve({ status: 'failed' as const, error: 'platform recovery coordinator is unavailable' }))
    if (result.status === 'ready') {
      const agentUserId = await guguAgentUserIdForSession(normalized, process.env)
      if (agentUserId) kickInboxForAgent(agentUserId, 'platform-recovery-retry')
    }
    return result
  })

  // (重)连接时的那一次对账:这台机器上每个 agent 此刻的条目。之后渲染层只吃 `agent-status-feed`。
  // Local reachability uses the command queue's holding fact, including live sibling instances.
  deps.handleShellChannel(AGENT_HOLDING_CHANNEL, async (_event, agents: unknown) => {
    if (!Array.isArray(agents)) throw new Error('Agent holding request must be an array')
    if (deps.askAccountProcess) return deps.askAccountProcess(AGENT_HOLDING_CHANNEL, [agents])
    const deviceId = await localDeviceId()
    if (!deviceId) throw new Error('This computer is not identified')
    const local = agents.filter(row => row?.deviceId === deviceId)
    if (!local.length) return {}
    const lease = deviceRuntimeHost()?.getRuntimeLease()
    const auth = await readAuth()
    if (!lease || lease.deviceId !== deviceId || !auth || auth.userId !== lease.ownerId) throw new Error('Local agent host is not ready')
    const resolve = createDeviceCommandHoldingResolver({
      client: makeIdentityClient(auth.accessToken) as unknown as DeviceRuntimeIdentityClient,
      deviceId, instanceId: lease.runtimeInstanceId, env: process.env,
    })
    const holdings = await Promise.all(local.map(async row => {
      const id = requiredSessionpageAgentId(row.agentUserId)
      return [id, await resolve({ type: 'agent.deliver', payload: { agent_user_id: id } })] as const
    }))
    if (deviceRuntimeHost()?.getRuntimeLease()?.ownerId !== auth.userId) throw new Error('Agent holding owner changed')
    return Object.fromEntries(holdings)
  })
  ipcMain.handle('agent-status-feed:snapshot', () => agentStatusFeed.snapshot())

  deps.handleShellChannel(OPEN_AGENT_FILE_CHANNEL, async (
    _event,
    agentUserId: unknown,
    filePath: unknown,
  ) => {
    if (deps.askAccountProcess) return deps.askAccountProcess(OPEN_AGENT_FILE_CHANNEL, [agentUserId, filePath])
    const path = requiredSessionpageFilePath(filePath)
    const target = await readSessionpageOpenTarget(requiredSessionpageAgentId(agentUserId))
    if (!target) throw new Error('这个智能体在本机没有可打开的任务会话映射')
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('任务页运行时不可用')
    if (!(await emdash.emdashSessionExists(target))) {
      throw new Error('映射的任务或 Session 已不存在')
    }
    // 会话已经由打开会话的那一条路(gugu-links.openLink)打开了,这里只开它工作区里的文件。
    await emdash.emdashOpenSessionFile(target, path)
    return target
  })
}
