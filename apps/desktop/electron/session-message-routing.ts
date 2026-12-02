// The session message routing helpers, split out of main.ts: the router that admits a session message into this
// machine's sessions (waking a cold target), a native session's sender binding and cross-machine caller facts, the local
// half of identity and id-prefix addressing, and the host side of session_message. main.ts keeps sessionMessageRouter,
// senderBinding, localSessionsOfAgents, remoteCaller, resolvePrefixes and unifiedSessionMessage as local consts built
// from these factories, at the places they stood inside app.whenReady's `if (emdash)`.
import { listAgents, listReapedAgents, type RuntimeAuth } from '@gugu/core'
import { accountAttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import type { SessionFileInput } from '@gugu/core/cloud/sessionAttachments'
import { uploadSessionFiles } from '@gugu/core/local/agent/sessionFileHandoff'
import type { RemoteSessionCaller } from '@gugu/session-core/session-record/contract'
import type { SessionMessage } from '@shared/core/sessions/sessions'
import { createLogger } from './lib/logger'
import type { CrossMachineSessions } from './cross-machine-sessions'
import { handleUnifiedSessionMessage, type UnifiedRecipientResult } from './unified-session-message'
import type { EmdashSessionStartInfo as EmdashStartInfo } from './sessionpage/host-api/session-state'
import {
  SessionWakeError,
  type SessionpageLocalDeliveryRouter,
} from './sessionpage/session-injection'
import type { LocalSessionPeer } from './sessionpage/emdash-agent-registry'
import { resolveSessionpageSenderBinding } from './sessionpage/session-addressing'
import { guguAgentUserIdForSession } from './sessionpage/sessionpage-session-agent'
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
// 仅类型:编译期擦除,不会把会话页主进程图提升到 app.setPath 之前(运行时加载见 whenReady 里的动态 import)。
import type { SessionAction } from './sessionpage/emdash-main-bridge'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
// main.ts's LocalSessionBridgeContext: the same alias of the real start info, without `lifecycle`.
type LocalSessionBridgeContext = Omit<EmdashStartInfo, 'lifecycle'>

export interface SessionMessageRouterDeps {
  /** main.ts module-level `let sessionpagePlatformRecovery`: assigned later in the same block, so read on each message. */
  sessionpagePlatformRecovery: () => SessionpagePlatformRecoveryCoordinator | null
  /** The callback's `const localDelivery`, declared before the router. */
  localDelivery: SessionpageLocalDeliveryRouter
}

export function createSessionMessageRouter(deps: SessionMessageRouterDeps) {
  const { localDelivery } = deps
  return async (sessionId: string, message: SessionMessage, signal?: AbortSignal, beforeAdmission?: () => void) => {
    signal?.throwIfAborted()
    beforeAdmission?.()
    const ready = await deps.sessionpagePlatformRecovery()?.ensureReady(sessionId, `session-message:${message.kind ?? 'ordinary'}`)
    signal?.throwIfAborted()
    beforeAdmission?.()
    if (ready?.status === 'failed') {
      createLogger('session-message').error({ sessionId, messageId: message.id, error: ready.error }, 'platform credential recovery failed; message remains pending')
      return {
        status: 'not-ready' as const,
        preserve: true,
        reason: `platform model access could not be restored (${ready.error})`,
      }
    }
    const attempt = async () => {
      signal?.throwIfAborted()
      beforeAdmission?.()
      const result = await localDelivery.tryInjectSessionMessage(sessionId, message, beforeAdmission)
      return result === false ? 'not-live' as const : result
    }
    let accepted: Exclude<Awaited<ReturnType<typeof attempt>>, 'not-live'>
    if (message.kind === 'session-direct') {
      // #6546 冷目标:与收件箱同一个唤醒入口,等准入后再投一次;叫不醒带着原因报回发送方。
      try {
        accepted = await localDelivery.injectWithWake(sessionId, attempt, signal, beforeAdmission)
      } catch (error) {
        if (!(error instanceof SessionWakeError)) throw error
        return { status: 'not-ready' as const, reason: `target session not live — ${error.message}` }
      }
    } else {
      const first = await localDelivery.tryInjectOrWake(sessionId, message, beforeAdmission)
      if (first === false) return { status: 'not-ready' as const }
      accepted = first
    }
    if (accepted !== true) {
      void accepted.completion.catch((error) => {
        createLogger('session-message').warn({
          sessionId,
          messageId: message.id,
          turnId: accepted.turnId,
          error: error instanceof Error ? error.message : String(error),
        }, 'native session message turn failed after acceptance')
      })
    }
    return {
      status: 'accepted' as const,
      messageId: message.id,
      ...(accepted === true ? {} : { nativeReceiptId: accepted.turnId }),
    }
  }
}

export function createSenderBinding() {
  return async (context: LocalSessionBridgeContext, ownerUserId: string | null) => {
    return resolveSessionpageSenderBinding(context.sessionId, {
      listRoster: () => listAgents(process.env, { includeGuests: true }),
      ownerUserId,
    })
  }
}

export interface LocalSessionsOfAgentsDeps {
  /** The callback's `const localDelivery`, declared before this helper. */
  localDelivery: SessionpageLocalDeliveryRouter
}

/**
 * 身份写法的收件人在本机是哪条会话(本机名录 → 它的投递属主报的会话),以及哪些已被删除 —— reaper 的墓碑是唯一能把
 * 「不可达」说成「已删除」的证据。只读;投递与 `session:` 同一条路(编排层的 message 动作)。
 */
export function createLocalSessionsOfAgents(deps: LocalSessionsOfAgentsDeps) {
  const { localDelivery } = deps
  return async (userIds: string[]) => {
    const tombstones = await listReapedAgents(process.env)
    const deletedRecipients = tombstones
      .filter((tombstone) => userIds.includes(tombstone.gugu_user_id))
      .map((tombstone) => ({ userId: tombstone.gugu_user_id, name: tombstone.name }))
    const sessions = new Map(userIds.flatMap((userId) => {
      const sessionId = localDelivery.sessionIdForAgent(userId)
      return sessionId ? [[userId, sessionId] as const] : []
    }))
    return { sessions, deletedRecipients }
  }
}

export interface RemoteCallerDeps {
  /** The callback's `const emdash`, loaded before this point and never reassigned. */
  emdash: EmdashBridgeModule
  /** main.ts function declaration. */
  crossMachine: () => CrossMachineSessions
  /** The callback's local helper declared above this one. */
  senderBinding: ReturnType<typeof createSenderBinding>
}

// agent 的 session_* 跨机器:发起方自述 —— 另一台机器执行时,凡本机从发起方会话行上读的都由它带过去。
export function createRemoteCaller(deps: RemoteCallerDeps) {
  const { emdash, crossMachine, senderBinding } = deps
  return async (auth: RuntimeAuth, context: LocalSessionBridgeContext): Promise<RemoteSessionCaller> => {
    const machine = await crossMachine().thisDevice()
    const agentUserId = await senderBinding(context, auth.userId).then((binding) => binding.guguAgentUserId, () => null)
    const facts = await emdash.sessionCallerFacts(context)
    return { deviceId: machine.deviceId, deviceLabel: machine.label, agentUserId, ...facts }
  }
}

export interface ResolvePrefixesDeps {
  /** main.ts function declaration. */
  crossMachine: () => CrossMachineSessions
  emdash: Pick<EmdashBridgeModule, 'listLocalSessions'>
}

export function createResolvePrefixes(deps: ResolvePrefixesDeps) {
  const { crossMachine, emdash } = deps
  // Lookup accepts a full ID or its first 8+ characters, with this machine's session list as the local half.
  const localAddressRows = async () => (await emdash.listLocalSessions()).sessions
    .map((session) => ({ sessionId: session.conversationId, agentUserId: session.agent?.userId ?? null, title: session.title }))
  return (input: { sessionIds: string[]; agentIds: string[] }, signal?: AbortSignal) =>
    crossMachine().resolveIdPrefixes(input, localAddressRows, signal)
}

export interface UnifiedSessionMessageDeps {
  /** The callback's `const emdash`, loaded before this point and never reassigned. */
  emdash: EmdashBridgeModule
  /** main.ts function declarations. */
  crossMachine: () => CrossMachineSessions
  localSessionPeers: (emdash: EmdashBridgeModule, auth: RuntimeAuth, sessionId?: string) => Promise<LocalSessionPeer[]>
  /** The callback's local helpers declared above this one. */
  senderBinding: ReturnType<typeof createSenderBinding>
  remoteCaller: ReturnType<typeof createRemoteCaller>
  localSessionsOfAgents: ReturnType<typeof createLocalSessionsOfAgents>
  resolvePrefixes: ReturnType<typeof createResolvePrefixes>
}

// #4562 —— 本机直投唯一入口 session_message 的宿主收敛点。寻址解析在 unified-session-message.ts(可单测);
// 投递只有一条:会话页后端编排的 message 动作(身份写法先换成它那条会话)。
export function createUnifiedSessionMessage(deps: UnifiedSessionMessageDeps) {
  const { emdash, crossMachine, localSessionPeers, senderBinding, remoteCaller, localSessionsOfAgents, resolvePrefixes } = deps
  return async (
    auth: RuntimeAuth,
    context: LocalSessionBridgeContext,
    record: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> => {
    signal.throwIfAborted()
    const prepareFiles = async (files: SessionFileInput[], targets: Array<{sessionId: string; deviceId?: string; agentId?: string}>) => {
        await crossMachine().assertFileHandoffSupported(targets.flatMap(target => target.deviceId && !target.agentId ? [target.deviceId] : []))
        const sender = await senderBinding(context, auth.userId)
        if (!sender.guguAgentUserId || !auth.accessToken) throw new Error('Session file handoff requires an Agent identity')
        const caller = await remoteCaller(auth, context)
        const recipients: string[] = []
        for (const target of targets) {
          let agentId: string | null = target.agentId ?? null
          if (agentId) { recipients.push(agentId); continue }
          if (!target.deviceId) agentId = await guguAgentUserIdForSession(target.sessionId, process.env)
          else {
            const peers = await crossMachine().runOnDevice(target.deviceId, caller, { action: 'peers', session_id: target.sessionId }, signal) as Array<Record<string, unknown>>
            const peer = peers.find(row => row.sessionId === target.sessionId || row.session_id === target.sessionId)
            const identity = peer?.identity as { users?: { id?: string } } | undefined
            agentId = typeof peer?.agentUserId === 'string' ? peer.agentUserId : typeof peer?.agent_user_id === 'string' ? peer.agent_user_id.replace(/^user:/, '') : identity?.users?.id ?? null
          }
          if (!agentId) throw new Error(`Session attachment recipient has no Agent identity: session:${target.sessionId}`)
          recipients.push(agentId)
        }
        const endpoint = await accountAttachmentsEndpoint({ supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(), getAccessToken: async () => auth.accessToken })
        signal.throwIfAborted()
        return uploadSessionFiles(endpoint, files, { agentId: sender.guguAgentUserId, sessionId: context.sessionId, recipients, beforeCommit: async () => signal.throwIfAborted() })
    }
    return handleUnifiedSessionMessage(record, {
      prepareFiles,
      graphMessage: async (sessionIds, text, said) => await emdash.runSessionAction(
        context,
        { action: 'message', session_ids: sessionIds, text, ...said } as SessionAction,
        signal,
      ) as { recipients: UnifiedRecipientResult[] },
      // 调用者是谁(判自指):分叉的 context 已被改写成来源会话。
      caller: { sessionId: context.sessionId, runtimeFork: context.sourceSessionId !== undefined },
      localSessionsOfAgents,
      // #5048 `gugu:<号>` 是 `user:` 键的短写法:名录就是 session_peers 那一份,❌ 不另开一条查号的路。
      resolveLocalGuguNumbers: async (numbers) => {
        const peers = await localSessionPeers(emdash, auth)
        const byNumber = new Map<number, string>()
        for (const peer of Array.isArray(peers) ? peers : []) {
          const users = peer?.identity?.users
          if (typeof users?.gugu_number === 'number' && typeof users?.id === 'string' && numbers.includes(users.gugu_number)) {
            byNumber.set(users.gugu_number, users.id)
          }
        }
        return byNumber
      },
      resolvePrefixes: (input) => resolvePrefixes(input, signal),
      receivedMessageIds: (prefix) => emdash.receivedMessageIds(context.sessionId, prefix),
      localSessionIds: (sessionIds) => emdash.localSessionIds(sessionIds),
      remote: crossMachine().messageDeps(() => remoteCaller(auth, context), signal),
    })
  }
}
