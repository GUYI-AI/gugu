// The device's session-page runtime bridge, split out of main.ts: the delivery bridge with its agent-session start,
// the app inbox, rejected inbox input and the local session-direct inbox. main.ts keeps createDeviceSessionpageBridge
// as a function declaration that builds the deps and calls this each time, so every caller gets what it got before.
import { provisionSessionpageAgentOneTrip, type RuntimeAuthProvider } from '@gugu/core'
import type { AppInboxPort } from '@gugu/core/local/agent/appInbox'
import { egress } from '@gugu/core/shared/egress'
import { createLogger } from './lib/logger'
import type { SessionpageLocalDeliveryRouter } from './sessionpage/session-injection'
import { createDeviceDeliveryBridge } from './sessionpage/device-delivery-bridge'
import { provisionSessionpageAgentForSession, sessionpageAgentSessionForStart } from './sessionpage/emdash-agent-provisioning'
import { isRetiredAssistant, isRetiredAssistantAgent } from './sessionpage/retired-assistant'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
type DeliveryBridgeOptions = Parameters<typeof createDeviceDeliveryBridge>[1]

export interface DeviceSessionpageBridgeDeps {
  getSessionpageLocalDelivery: () => SessionpageLocalDeliveryRouter
  stopSessionpageAgent: NonNullable<DeliveryBridgeOptions['stopAgent']>
  retireSessionpageAgent: NonNullable<DeliveryBridgeOptions['retireAgent']>
  ensureSessionpageSessionReady: NonNullable<DeliveryBridgeOptions['ensureSessionReady']>
  applyAgentModelSelectionOnDevice: NonNullable<DeliveryBridgeOptions['applyAgentModelSelection']>
  desktopAuthProvider: () => RuntimeAuthProvider
  loadEmdashBridge: () => EmdashBridgeModule | null
  /** main.ts's `authProvider` (a let): read each time an agent session starts, not when the bridge is built. */
  authProvider: () => RuntimeAuthProvider | null
  /** main.ts declares `localDeviceId` after createDeviceSessionpageBridge: read only when an agent session starts. */
  localDeviceId: () => Promise<string | null>
}

export function buildDeviceSessionpageBridge(deps: DeviceSessionpageBridgeDeps) {
  const { getSessionpageLocalDelivery, stopSessionpageAgent, retireSessionpageAgent, ensureSessionpageSessionReady,
    applyAgentModelSelectionOnDevice, desktopAuthProvider, loadEmdashBridge } = deps
  const bridge = createDeviceDeliveryBridge(getSessionpageLocalDelivery(), {
    stopAgent: stopSessionpageAgent,
    retireAgent: retireSessionpageAgent,
    ensureSessionReady: ensureSessionpageSessionReady,
    // A failed read delivers as before; the database refuses the assistant's replies either way.
    runtimeRetired: async (agentUserId) => {
      const auth = await desktopAuthProvider().getAuth()
      if (!auth?.accessToken) return false
      return isRetiredAssistant({ userId: auth.userId, accessToken: auth.accessToken }, agentUserId).catch((error: unknown) => {
        createLogger('assistant/retired').warn({ agentUserId, error: String(error) }, 'Retired assistant check failed; delivering')
        return false
      })
    },
    claimedSessionSources: (sessionId, messageIds) => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-life: the session page module is not loaded')
      return emdash.claimedSessionSources(sessionId, messageIds)
    },
    applyAgentModelSelection: applyAgentModelSelectionOnDevice,
    // #6264 远端建 agent:目标机器(比如刚装好的咕咕 server)还没装这个 agent 时先装上,再进启动预算。
    ensureAgentInstalled: async (agentType, signal) => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page agent session runtime is unavailable')
      await emdash.ensureSessionpageAgentInstalled(agentType, signal)
    },
    startAgentSession: async (input) => {
      // #4181 —— bridge 段测点：claim→embedded 入口之间曾静默挂死（mac1 实测 begin 日志缺席），
      // 三个 await 各落一行，挂点自己报名。
      const bridgeLog = createLogger('sessionpage/agent-session-bridge')
      const bridgeStartedAt = Date.now()
      const bmark = (stage: string) =>
        bridgeLog.info({ agentUserId: input.agentUserId, stage, elapsedMs: Date.now() - bridgeStartedAt }, 'agent.create bridge stage — #4181')
      bmark('begin')
      const auth = await deps.authProvider()?.getAuth()
      if (!auth || auth.userId !== input.ownerUserId) {
        throw new Error(`session-page agent session owner mismatch for ${input.agentUserId}`)
      }
      bmark('auth-ok')
      const deviceId = await deps.localDeviceId()
      if (!deviceId || deviceId !== input.deviceId) {
        throw new Error(`session-page agent session device mismatch for ${input.agentUserId}`)
      }
      bmark('device-resolved')
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page agent session runtime is unavailable')
      bmark('sessionpage-loaded')
      const existingSessionId = await sessionpageAgentSessionForStart(input.agentUserId, auth.userId)
      // gugu-dev#1708 The personal assistant is retired: it is not started here, nor moved here.
      if (await isRetiredAssistantAgent(auth, input.agentUserId)) throw new Error('assistant_retired')
      if ((await deps.authProvider()?.getAuth())?.userId !== auth.userId) throw new Error('Agent creation account changed')
      return emdash.startSessionpageAgentSession({
        agentUserId: input.agentUserId,
        existingSessionId,
        displayName: input.displayName,
        agentType: input.agentType,
        projectPath: input.projectPath,
        chatId: input.chatId,
        initialText: input.initialText,
        initialPrompt: input.initialPrompt,
        initialMessageId: input.initialMessageId,
        initialChatPublicId: input.initialChatPublicId,
        initialChatKind: input.initialChatKind,
        specialFocus: input.specialFocus,
        avatar: input.avatar,
        model: input.model,
        effort: input.effort,
        permissionMode: input.permissionMode,
        childHarness: input.childHarness,
        signal: input.signal,
      }, async (session) => {
        const provisioned = await provisionSessionpageAgentForSession({
          sessionId: session.sessionId,
          providerId: session.providerId,
          surface: 'acp',
          cwd: session.projectPath,
          projectId: session.projectId,
          agentUserId: session.agentUserId,
          displayName: session.displayName,
          chatId: session.chatId,
        }, {
          getAuth: async () => ({
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken ?? '',
            userId: auth.userId,
          }),
          resolveDeviceId: async () => deviceId,
          resolveProjectName: (projectId: string) => emdash.emdashProjectName(projectId),
          birthGroupOf: (sessionId: string) => emdash.emdashBirthGroup(sessionId),
          provisionOneTrip: (input) => provisionSessionpageAgentOneTrip({ ...input, fetchImpl: egress.fetch }),
          env: process.env,
        })
        if (!provisioned) throw new Error(`session-page agent session ${session.sessionId} has no addressable identity`)
        return {
          guguAgentUserId: provisioned.guguAgentUserId,
          chatId: provisioned.chatId,
          created: false,
        }
      })
    },
  })
  const appInboxPort = () => {
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('session-page session runtime is unavailable')
    return emdash.appInbox
  }
  return {
    ...bridge,
    appInbox: {
      refusal: (source: string) => appInboxPort().refusal(source),
      pull: (agentUserId: string, required?: string) => appInboxPort().pull(agentUserId, required),
      ack: (input: Parameters<AppInboxPort['ack']>[0]) => appInboxPort().ack(input),
      recordFailure: (input: Parameters<AppInboxPort['recordFailure']>[0]) => appInboxPort().recordFailure(input),
    },
    rejectAgentInbox: async (input: import('@gugu/core/local/agent/agentInboxReader').AgentInboxInjectionInput, cause: unknown) => {
      const local = (input.sources ?? []).filter(source => source.row.localSessionDirect);
      if (local.length) {
        const emdash = loadEmdashBridge();
        if (!emdash) throw new Error('session-page session runtime is unavailable');
        for (const source of local) emdash.rejectPendingSessionDirectMessage(source.row.localSessionDirect!.sessionId, source.row.id, cause);
      }
      const sessionId = getSessionpageLocalDelivery().sessionIdForAgent(input.agentUserId);
      if (!sessionId) throw new Error(`No recipient session owns rejected inbox input for ${input.agentUserId}`);
      const emdash = loadEmdashBridge();
      if (!emdash) throw new Error('session-page session runtime is unavailable');
      emdash.sessionLife().rejectInbox({ sessionId, text: input.text, kind: 'inbox-batch',
        sources: (input.sources ?? []).map(source => ({ ...source, agentUserId: input.agentUserId })) }, cause);
    },
    fetchLocalSessionDirectInbox: async (agentUserId: string) => {
      // @@@4629 属主解析走认领者注册表 —— ❌ 别退回「查会话页 agent 注册表,查不到再查 local-session」:
      // 那两个是内核角色,promote 把 native 认领者(codex app-server / opencode serve-attach)扶正时正好
      // 会把它们摘掉,于是 pty 腿在这里恒为空手 —— `session_spawn` 的启动委托永远取不到,child 在
      // `waitForNextInjectedTurnLive` 上挂满 90s 后被补偿删除。
      // 认领基数暂时 >1 时 `sessionIdForAgent` 会 THROW —— 那是交接窗口里的**结构歧义**,
      // 由 router 判(prepare 装 blocker → await 旧认领者异步处置,这段窗口里两家同时在册)。
      // 它必须响亮,但❌ 不该顺手把这一轮的**云端**收件箱拉取也带走:那两件事没有关系。
      // ⇒ 在这一格收住并 loud log,本机投影这一轮空手,下一个触发重来。
      let sessionId: string | null = null
      try {
        sessionId = getSessionpageLocalDelivery().sessionIdForAgent(agentUserId)
      } catch (error) {
        createLogger('sessionpage/deliver').error(
          { agentUserId, err: error instanceof Error ? error.message : String(error) },
          '本机 session-direct 投影解析不出唯一属主(交接窗口的结构歧义):本轮不取本机行,云端拉取照常',
        )
        return []
      }
      // ⚠️ 下面三条都会「空手而归」，但原因完全不同，而空手对调用方长得一模一样：
      // 其中一条（本机没有待投的启动委托）正是 codex 全新会话僵满 90 秒的那个状态。
      // 分不出来就没法判是「没人投」还是「投了没取到」，所以逐条记名。
      if (!sessionId) {
        createLogger('sessionpage/deliver').warn(
          { agentUserId },
          '本机 session-direct 投影空手:这个 agent 还没有 live 的会话属主',
        )
        return []
      }
      const emdash = loadEmdashBridge()
      if (!emdash) {
        createLogger('sessionpage/deliver').warn(
          { agentUserId, sessionId },
          '本机 session-direct 投影空手:任务页运行时没装载',
        )
        return []
      }
      const pending = emdash.listPendingSessionDirectMessages(sessionId)
      if (pending.length === 0) {
        createLogger('sessionpage/deliver').debug(
          { agentUserId, sessionId },
          '本机 session-direct 投影空手:这条会话没有待投的启动委托',
        )
      }
      return pending.map((message) => ({
        chatId: `local-session:${sessionId}`,
        chatKind: 'dm' as const,
        chatPublicId: null,
        chatName: null,
        chatCreatorUserId: null,
        listenMode: 'active',
        notificationLevel: 'all',
        lastReadSeq: 0,
        id: message.id,
        seq: message.seq,
        senderUserId: agentUserId,
        senderType: 'agent',
        senderDisplayName: null,
        senderGuguNumber: null,
        content: '',
        contentType: 'text',
        toUserIds: [agentUserId],
        isWhisper: true,
        replyToMessageId: null,
        replyToSenderUserId: null,
        replyToContent: null,
        threadRootId: null,
        isThreadRoot: false,
        createdAt: new Date().toISOString(),
        localSessionDirect: { sessionId, envelope: message.text },
      }))
    },
    markLocalSessionDirectRead: async ({ sessionId, messageId }: { agentUserId: string; sessionId: string; messageId: string }) => {
      const emdash = loadEmdashBridge()
      if (!emdash) throw new Error('session-page session runtime is unavailable')
      emdash.acceptPendingSessionDirectMessage(sessionId, messageId)
    },
  }
}

export function createDeviceSessionpageBridgeFactory(readDeps: () => DeviceSessionpageBridgeDeps) {
  return () => buildDeviceSessionpageBridge(readDeps())
}
