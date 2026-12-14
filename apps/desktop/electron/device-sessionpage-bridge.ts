// Device delivery and inbox operations. The factory reads dependencies afresh for each bridge.
import { claimSessionForAccount } from './session/main/core/sessions/session-owner'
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

interface DeviceSessionpageBridgeDeps {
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
          birthGroupOf: (sessionId: string) => emdash.emdashBirthGroup(sessionId),
          birthExpertOf: (sessionId: string) => emdash.emdashBirthExpert(sessionId),
          provisionOneTrip: (input) => provisionSessionpageAgentOneTrip({ ...input, fetchImpl: egress.fetch }),
          claimSession: claimSessionForAccount,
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
  const requireSessionRuntime = () => {
    const emdash = loadEmdashBridge()
    if (!emdash) throw new Error('session-page session runtime is unavailable')
    return emdash
  }
  const appInboxPort = () => requireSessionRuntime().appInbox
  return {
    ...bridge,
    appInbox: {
      refusal: (source: string) => appInboxPort().refusal(source),
      pull: (agentUserId: string, required?: string) => appInboxPort().pull(agentUserId, required),
      ack: (input: Parameters<AppInboxPort['ack']>[0]) => appInboxPort().ack(input),
      recordFailure: (input: Parameters<AppInboxPort['recordFailure']>[0]) => appInboxPort().recordFailure(input),
    },
    rejectAgentInbox: async (input: import('@gugu/core/local/agent/agentInboxReader').AgentInboxInjectionInput, cause: unknown) => {
      const sessionId = getSessionpageLocalDelivery().sessionIdForAgent(input.agentUserId);
      if (!sessionId) throw new Error(`No recipient session owns rejected inbox input for ${input.agentUserId}`);
      requireSessionRuntime().sessionLife().rejectInbox({ sessionId, text: input.text, kind: 'inbox-batch',
        sources: (input.sources ?? []).map(source => ({ ...source, agentUserId: input.agentUserId })) }, cause);
    },
  }
}

export function createDeviceSessionpageBridgeFactory(readDeps: () => DeviceSessionpageBridgeDeps) {
  return () => buildDeviceSessionpageBridge(readDeps())
}
