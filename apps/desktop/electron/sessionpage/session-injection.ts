// Session-page delivery uses each harness control channel; it never writes to a PTY.
//
// S2b(pull/收件箱):本模块只剩「字节怎么进一个活着的 harness 会话」——conversation 键控的唯一
// 注入权威、per-harness 两档注入时机、窄注入契约。耐久队列/结算/清扫那半(mapped-but-not-live 记债、
// settlements、sweep、revoke/tombstone、重复投递仪表)已随 push 模型整体退役:聊天消息的耐久层在云端
// (消息本体+游标);本机发给会话的消息排在 session-life 的队列里,由它经这里注入。
import { randomUUID } from 'node:crypto'
import { declaredInjectionTiming } from '@gugu/session-core/agents/plugins'
import {
  resolveSessionpageSessionIntegration,
  type SessionpageSessionSurface,
} from '@gugu/session-plugins/agents'
import type {
  AgentRuntimeBridge,
  AgentDeliveryToolNames,
} from '@gugu/core/local/agent/deviceCommandRuntime'
import type {
  AgentInboxSource,
  AgentInboxInjectionResult,
  AgentInboxInjectionVerdict,
  AgentInboxDeliveryTiming,
} from '@gugu/core/local/agent/agentInboxReader'
import { createLogger } from '../lib/logger'
import type { SessionMessageDelivery } from '@shared/core/sessions/sessions'
import { SessionArchivedError, type SessionArchivalState } from '@gugu/core/shared/sessionArchival'
import { agentStatusFeed, type AgentStatusFeed } from './agent-status-feed'

function deliveryLogger() {
  return createLogger('sessionpage/deliver')
}

/** 叫不醒:原因写在 detail 里,调用方原样报出去(`SESSION_DIRECT_NOT_LIVE` 的原因、收件箱那一行 error),❌ 静默返回。 */
export class SessionWakeError extends Error {
  constructor(readonly sessionId: string | null, detail: string) {
    super(detail)
    this.name = 'SessionWakeError'
  }
}

export interface SessionpageDeliveryTarget {
  /** Await the native owner's admission boundary after a host-driven reopen, when one exists. */
  waitUntilReady?(sessionId: string): Promise<void>
  /**
   * The provider control channel a mapped session runs on, for the per-harness injection
   * capability lookup (declared in each provider's descriptor — spec session-injection).
   * null = this target holds no registration for that session.
   */
  sessionProviderSurface(
    deliveryKey: string,
  ):
    | { providerId: string; surface: SessionpageSessionSurface }
    | null
    | Promise<{ providerId: string; surface: SessionpageSessionSurface } | null>
  /** 日志里认人用:一条投递到底被谁认领了(不写就打 unknown)。 */
  readonly deliveryTargetName?: string
  /**
   * Owner 交接编排的**同步释放点**:只摘这个认领者的 live 映射,不做 transport 处置。
   * 有它 = 释放是同步的;没有它而有 `unregisterAgent` = 释放含异步处置(app-server 类)。
   */
  // 清别的属主时保留同一会话（含尚未认领的启动进程）；裸 id 仍释放全部。
  releaseAgentClaim?(agentUserId: string, preserveSessionId?: string): void
  /**
   * Full release including any transport disposal this claimant owns. `onReleased` fires exactly
   * once, at the synchronous point the live entry is removed — immediately when the claimant does
   * not hold the agent. Owner 替换装在这个释放点上,避免 owner=0 / 跨 await 双主的可观测窗口
   * (spec session-injection「认领者是注册表」)。
   */
  unregisterAgent?(agentUserId: string, onReleased?: () => void): void | Promise<void>
  /** Exact provider-visible tool names for envelopes injected through this transport. */
  readonly deliveryToolNames?: AgentDeliveryToolNames
  /**
   * @@@4526B 取消这个 agent 在飞的那一轮(不拆会话、不动进程)。owner 删除 agent 时由删除序调用——
   * 删除是"停下它"的意思。返回 false = 此刻没有可取消的轮(no-op);通道自己的失败照常抛。
   * 未声明 = 这条腿还没接通取消,调用方据此 fail loud,❌ 不当成"已经停了"。
   */
  cancelTurn?(agentUserId: string): Promise<boolean>
  /** Mapped session-page conversation id for this gugu agent, or null → not a session-page agent. */
  boundSessionIdByAgent(agentUserId: string): string | null
  /** Resolve a stable product conversation id without requiring social identity provisioning. */
  deliveryKeyForSession?(sessionId: string): string | null | Promise<string | null>
  /** Recent provider tool actions owned by this session-page session. */
  recentActionsForAgent?(agentUserId: string): {
    actions: string[]
    lastActionAt: string | null
  } | null | Promise<{
    actions: string[]
    lastActionAt: string | null
  } | null>
  /**
   * The ONLY injection entry an adapter has. false = the mapped adapter is not live right now and accepted no bytes;
   * infrastructure and live-adapter errors throw.
   *
   * ❌ 没有、也不会有 `messages[]` 批量入口:一个快照要并成一条,那件事归读者(合并做一次,单一属主
   * 在 deliveryEnvelope 的 mergeDeliveryEnvelopes),不归每个 adapter 各做一遍 —— 重复的 merge 已经
   * 漂过一次。
   */
  tryInjectSessionMessage(
    sessionId: string,
    message: { id: string; text: string; kind?: 'ordinary' | 'session-direct'; delivery?: SessionMessageDelivery; deferredDispatch?: true },
    /** Host-local owner/epoch assertion, also checked by the adapter at its actual byte admission. */
    beforeAdmission?: () => void,
  ): Promise<boolean | SessionpageTurnReceipt>
  /**
   * A leg owned by the host's session lifecycle (ACP) never injects from the reader: it takes the unit into its
   * durable queue with the rows it settles, and marks them read when the agent accepts it. The returned completion
   * settles with the row: accepted, or failed with what the host disclosed.
   */
  enqueueInbox?(sessionId: string, unit: { text: string; agentUserId: string; sources: readonly AgentInboxSource[] }): Promise<void>
  /** Whether this session's inbox goes through `enqueueInbox`; absent = every session of a target that has it. */
  queuesInbox?(sessionId: string): boolean
  /** A typed-into terminal took this unit: kept as accepted by session-life, which owes its receipt (@@@owed-reads). */
  recordTypedInbox?(sessionId: string, unit: { text: string; agentUserId: string; sources: readonly AgentInboxSource[] }): void
}

export type SessionpageSessionMessage = {
  id: string
  text: string
  kind?: 'ordinary' | 'session-direct'
}

export interface SessionpageTurnReceipt {
  turnId: string
  completion: Promise<void>
  /** True when the machine admitted bytes into its visible queue instead of starting a live turn. */
  queued?: boolean
}

type SessionpageInjectionTiming = 'next-tool-call' | 'idle-only'

interface SessionpageInjectionCapability {
  readonly providerId: string
  readonly surface: SessionpageSessionSurface
  readonly timing: SessionpageInjectionTiming
}

/**
 * Per-harness injection timing, resolved from the provider's own descriptor declaration
 * (`SessionpageSessionIntegration.injection`, in `impl/<name>/session-bundle.ts`).
 *
 * 内核这里没有每家一行的表:声明的 SSOT 在各家 descriptor,加一家/升一档零内核 diff
 * (spec session-injection 的加家判据)。未知 provider/surface 由 registry exact lookup
 * fail loud;**声明缺席 = 未判定 → 最保守的 `idle-only`**,❌ 不从"有 ACP 入口"推断升档。
 */
function sessionInjectionCapabilityFor(
  providerId: string,
  surface: SessionpageSessionSurface,
): SessionpageInjectionCapability {
  return { providerId, surface, timing: declaredInjectionTiming(resolveSessionpageSessionIntegration(providerId, surface)) }
}

/** #5416 Route only to the conversation’s declared provider and surface. With no live registration we cannot guess an owner. */
async function sessionInjectionCapabilityForSession(
  target: SessionpageDeliveryTarget,
  deliveryKey: string,
): Promise<SessionpageInjectionCapability | null> {
  const channel = await target.sessionProviderSurface(deliveryKey)
  return channel ? sessionInjectionCapabilityFor(channel.providerId, channel.surface) : null
}

/** A session whose inbox its owner takes into the host's durable queue instead of being injected by the reader. */
function inboxQueued(owner: SessionpageDeliveryTarget, sessionId: string): boolean {
  return !!owner.enqueueInbox && (owner.queuesInbox?.(sessionId) ?? true)
}

type InboxUnitMessage = { id: string; text: string; kind?: 'ordinary' | 'session-direct'; sources?: readonly AgentInboxSource[] }

/** 暂时性的叫不醒:第 n 次失败后隔 min(首档 × 2^(n-1), 上限) 才再真起一次。 */
export const WAKE_RETRY_FIRST_MS = 30_000
const WAKE_RETRY_MAX_MS = 30 * 60_000

export class SessionpageLocalDeliveryRouter {
  private readonly wakeFlights = new Map<string, Promise<'reopened' | 'already-running'>>()
  /** @@@wake-gate Schedules, inbox and outbox retry independently. Without a shared gate an old Windows runtime
   * spawned dozens of times per minute (11-12, Windows). Park below-minimum runtimes until live and cap backoff for other failures.
   * ❌ During that interval return the remembered failure instead of spawning again. */
  private readonly wakeFailures = new Map<string, {
    error: SessionWakeError; reason: string; failures: number; retryAt: number;
    /** 已经记进日志的原因:同一个原因只记一行,之后静默;原因变了再记。 */
    loggedReason?: string;
  }>()

  constructor(
    private readonly targets: readonly SessionpageDeliveryTarget[],
    private readonly options: {
      waitUntilReady?: () => Promise<void>;
      archivalState?: (sessionId: string) => SessionArchivalState | null;
      confirmedRevision?: (agentId: string, state: SessionArchivalState) => number;
      messageRefused?: (sessionId: string, messageId: string, createdAt: string, cloudRevision?: number) => boolean;
      /** 宿主按原 conversation 重开(`ensureEmdashSession`)。 */
      wakeSession?: (sessionId: string) => Promise<unknown>;
      /** 这条会话由本机起的引擎进程此刻在不在(`session-process.ts` 的唯一事实);在 = 唤醒什么也起不了。 */
      processRunning?: (sessionId: string) => boolean;
      /** 这条会话最近一次启动失败是不是「harness 版本低于下界」(`spawn-failure.ts` 的唯一事实):是 = 重试也一样,等人。 */
      runtimeUpgradeRequired?: (sessionId: string) => boolean;
      now?: () => number;
      onWakeComplete?: (agentUserId: string, sessionId: string) => void;
      /**
       * A terminal session takes a message as text typed into its TUI. What waits for its next turn (deferred messages:
       * a rename notice, an App's `delivery: 'defer'`) goes ahead of the message in that same text, as an
       * ACP request's admission does it (`withDeferredMessagesBeforeAdmission`); otherwise the working edge the message
       * opens would type them in after it. `skipClaim`: the edge's own flush, which must not wait on itself.
       */
      withDeferredMessages?: <T extends { declined: boolean; requestId: string }>(
        sessionId: string, text: string, admit: (text: string) => Promise<T>, skipClaim?: boolean,
      ) => Promise<T>;
    } = {},
  ) {}

  async waitUntilReady(): Promise<void> {
    await this.options.waitUntilReady?.()
  }

  sessionArchivalForAgent(agentUserId: string): SessionArchivalState | null {
    const sessionId = this.sessionIdForAgent(agentUserId)
    const state = sessionId ? this.options.archivalState?.(sessionId) : null
    return state && this.options.confirmedRevision ? { ...state, cloudRevision: this.options.confirmedRevision(agentUserId, state) } : state ?? null
  }

  sessionMessageRefusedForAgent(agentUserId: string, messageId: string, createdAt: string, cloudRevision?: number): boolean {
    const sessionId = this.sessionIdForAgent(agentUserId)
    return sessionId ? this.options.messageRefused?.(sessionId, messageId, createdAt, cloudRevision) ?? false : false
  }

  private assertNotArchived(sessionId: string): void {
    if (this.options.archivalState?.(sessionId)?.archivedAt) throw new SessionArchivedError()
  }

  /** All delivery wakes reopen through the conversation owner. A running process may still be
   * starting or reconnecting MCP; reopening it would duplicate that owner. Read paths never wake it. */
  wakeSession(sessionId: string): Promise<'reopened' | 'already-running'> {
    // 同一条会话的并发唤醒(收件箱几路触发、几个发送方)合并成一次。
    const existing = this.wakeFlights.get(sessionId)
    if (existing) return existing
    const flight = this.wakeSessionOnce(sessionId).finally(() => {
      if (this.wakeFlights.get(sessionId) === flight) this.wakeFlights.delete(sessionId)
    })
    this.wakeFlights.set(sessionId, flight)
    return flight
  }

  private async wakeSessionOnce(sessionId: string): Promise<'reopened' | 'already-running'> {
    await this.waitUntilReady()
    this.assertNotArchived(sessionId)
    if (this.options.processRunning?.(sessionId)) {
      this.wakeFailures.delete(sessionId)
      return 'already-running'
    }
    if (!this.options.wakeSession) {
      throw new SessionWakeError(sessionId, 'session-page host wake is unavailable')
    }
    const now = this.options.now ?? Date.now
    const last = this.wakeFailures.get(sessionId)
    if (last && now() < last.retryAt) throw last.error
    try {
      await this.options.wakeSession(sessionId)
    } catch (error) {
      const said = `reopening the session failed: ${error instanceof Error ? error.message : String(error)}`
      const failures = (last?.failures ?? 0) + 1
      const parked = this.options.runtimeUpgradeRequired?.(sessionId) === true
      const retryAt = parked ? Infinity : now() + Math.min(WAKE_RETRY_FIRST_MS * 2 ** (failures - 1), WAKE_RETRY_MAX_MS)
      const wakeError = new SessionWakeError(sessionId, parked
        ? `${said} Not retried until this session is opened again after the fix.`
        : `${said} Next wake attempt not before ${new Date(retryAt).toISOString()}.`)
      this.wakeFailures.set(sessionId, { error: wakeError, reason: said, failures, retryAt, ...(last?.loggedReason ? { loggedReason: last.loggedReason } : {}) })
      throw wakeError
    }
    this.wakeFailures.delete(sessionId)
    return 'reopened'
  }

  private warnWakeFailureOnce(error: SessionWakeError, fields: Record<string, unknown>, msg: string): void {
    const remembered = error.sessionId ? this.wakeFailures.get(error.sessionId) : undefined
    if (remembered?.error === error) {
      if (remembered.loggedReason === remembered.reason) return
      remembered.loggedReason = remembered.reason
    }
    deliveryLogger().warn({ ...fields, error: error.message }, msg)
  }

  /** 这条会话 live 了(人打开了它、或别的路起来了):之前叫不醒的事实作废。 */
  sessionLive(sessionId: string): void {
    this.wakeFailures.delete(sessionId)
  }

  /** 按 agent 唤醒(收件箱与云端 agent.deliver):映射解析出 conversation,再走 {@link wakeSession}。 */
  async wakeAgentSession(agentUserId: string): Promise<void> {
    await this.waitUntilReady()
    const sessionId = this.sessionIdForAgent(agentUserId)
    if (!sessionId) throw new SessionWakeError(null, `agent ${agentUserId} has no session on this machine`)
    // 并进了别人正在进行的那次唤醒 ⇒ 「醒了」由发起那一方报,只报一次。
    const joined = this.wakeFlights.has(sessionId)
    const outcome = await this.wakeSession(sessionId)
    // 等待期间这个身份被换到了别的会话(或被删):❌ 替旧的那条会话报「醒了」。
    if (!joined && outcome === 'reopened' && this.sessionIdForAgent(agentUserId) === sessionId) {
      this.options.onWakeComplete?.(agentUserId, sessionId)
    }
  }

  /**
   * 「注入 → 不收就唤醒 → 等当前属主准入 → 再注入一次」—— 同步直投的唯一写法(`session:` 与 `user:` 两条腿都用它)。
   * 再注入还不收就带着原因抛,并留一行 warn:这条路原来一行日志都不写。
   */
  async injectWithWake<T>(
    sessionId: string,
    attempt: () => Promise<T | 'not-live'>,
    signal?: AbortSignal,
    beforeAdmission?: () => void,
  ): Promise<T> {
    signal?.throwIfAborted()
    beforeAdmission?.()
    const first = await attempt()
    if (first !== 'not-live') return first
    const fail = (error: SessionWakeError): never => {
      this.warnWakeFailureOnce(error, { sessionId }, 'session-direct target not live after wake')
      throw error
    }
    let outcome: 'reopened' | 'already-running'
    beforeAdmission?.()
    try {
      outcome = await this.wakeSession(sessionId)
    } catch (error) {
      if (error instanceof SessionWakeError) return fail(error)
      throw error
    }
    signal?.throwIfAborted()
    beforeAdmission?.()
    const state = outcome === 'already-running' ? 'the engine is running (not reopened)' : 'the session was reopened'
    const owner = await this.deliveryTargetForSession(sessionId)
    beforeAdmission?.()
    try {
      await owner?.target.waitUntilReady?.(sessionId)
    } catch (error) {
      // Keep owner revocation distinct from a live channel's readiness failure.
      beforeAdmission?.()
      return fail(new SessionWakeError(sessionId, `${state} but was not admitted: ${error instanceof Error ? error.message : String(error)}`))
    }
    signal?.throwIfAborted()
    beforeAdmission?.()
    const second = await attempt()
    if (second !== 'not-live') return second
    return fail(new SessionWakeError(sessionId, `${state} but its delivery channel did not accept the message`))
  }

  deliveryTargetFor(agentUserId: string): SessionpageDeliveryTarget | null {
    const owners = this.targets.filter((target) => target.boundSessionIdByAgent(agentUserId) !== null)
    if (owners.length > 1) {
      throw new Error(
        `Session-page delivery owner cardinality violation for ${agentUserId}: expected at most one live owner, got ${owners.length}`,
      )
    }
    return owners[0] ?? null
  }

  /** Resolve timing by the injection key. A Codex conversation's delivery key is its thread ID (#6927). */
  async deliveryTimingForAgent(agentUserId: string): Promise<AgentInboxDeliveryTiming | null> {
    const sessionId = this.sessionIdForAgent(agentUserId)
    if (!sessionId) return null
    const owner = await this.deliveryTargetForSession(sessionId)
    if (!owner) return null
    return (await sessionInjectionCapabilityForSession(owner.target, owner.deliveryKey))?.timing ?? null
  }

  /** The owner registry resolves both built-in and native providers by product conversation. */
  // @@@4629 Resolve through one owner registry. A built-in-only association would miss native conversations and their queued session_spawn intent.
  sessionIdForAgent(agentUserId: string): string | null {
    return this.deliveryTargetFor(agentUserId)?.boundSessionIdByAgent(agentUserId) ?? null
  }

  async deliveryTargetForSession(
    sessionId: string,
  ): Promise<{ target: SessionpageDeliveryTarget; deliveryKey: string } | null> {
    const resolved = await Promise.all(this.targets.map(async (target) => ({
      target,
      deliveryKey: await target.deliveryKeyForSession?.(sessionId) ?? null,
    })))
    const owners = resolved.filter((owner): owner is { target: SessionpageDeliveryTarget; deliveryKey: string } => Boolean(owner.deliveryKey))
    if (owners.length > 1) {
      throw new Error(
        `Session-page session delivery owner cardinality violation for ${sessionId}: expected at most one owner, got ${owners.length}`,
      )
    }
    return owners[0] ?? null
  }

  /** Session-keyed injection (`session:` direct messages and the session-message drain). */
  async tryInjectSessionMessage(
    sessionId: string,
    message: { id: string; text: string; kind?: 'ordinary' | 'session-direct'; delivery?: SessionMessageDelivery; deferredDispatch?: true },
    beforeAdmission?: () => void,
  ): Promise<boolean | SessionpageTurnReceipt> {
    return this.injectIntoSession(sessionId, message, { route: 'router.tryInjectSessionMessage' }, beforeAdmission)
  }

  /**
   * 本机排队消息(session-life 的队列)的注入:不收就经唯一的去重唤醒口({@link wakeSession})叫醒它、不等 ——
   * 消息留在队列里,通道起来后由 session-life 再投。哪一家、ACP 还是终端都一样(从前只有 ACP 那一家在注入里自己踢一脚)。
   */
  async tryInjectOrWake(
    sessionId: string,
    message: { id: string; text: string; kind?: 'ordinary' | 'session-direct' },
    beforeAdmission?: () => void,
  ): Promise<boolean | SessionpageTurnReceipt> {
    const accepted = await this.tryInjectSessionMessage(sessionId, message, beforeAdmission)
    if (accepted === false) {
      beforeAdmission?.()
      void this.wakeSession(sessionId).catch((error: unknown) => {
        if (error instanceof SessionWakeError) this.warnWakeFailureOnce(error, { sessionId, messageId: message.id }, 'session-message wake failed')
        else deliveryLogger().warn({ sessionId, messageId: message.id, error: error instanceof Error ? error.message : String(error) }, 'session-message wake failed')
      })
    }
    return accepted
  }

  /** #5416 Without a live registration leave bytes at the source for a later retry.
   * Require a receipt for queued work so a local queue is never reported as delivery. */
  private async injectIntoSession(
    sessionId: string,
    message: { id: string; text: string; kind?: 'ordinary' | 'session-direct'; delivery?: SessionMessageDelivery; deferredDispatch?: true },
    log: { route: string; agentUserId?: string },
    beforeAdmission?: () => void,
  ): Promise<boolean | SessionpageTurnReceipt> {
    beforeAdmission?.()
    this.assertNotArchived(sessionId)
    const owner = await this.deliveryTargetForSession(sessionId)
    beforeAdmission?.()
    const capability = owner ? await sessionInjectionCapabilityForSession(owner.target, owner.deliveryKey) : null
    beforeAdmission?.()
    if (!owner || !capability) {
      // 门里记着这条会话叫不醒:不在册就是那个原因,那一行已经记过了。
      if (this.wakeFailures.has(sessionId)) return false
      deliveryLogger().warn(
        { ...log, sessionId, deliveryKey: owner?.deliveryKey ?? null, messageId: message.id },
        'session 在注入权威处无登记,拒绝注入(消息留在来源侧,等登记出现的边界再投)',
      )
      return false
    }
    deliveryLogger().info(
      {
        ...log,
        messageId: message.id,
        sessionId,
        deliveryKey: owner.deliveryKey,
        providerId: capability.providerId,
        surface: capability.surface,
        timing: capability.timing,
      },
      'session-page inbox injection route selected',
    )
    this.assertNotArchived(sessionId)
    beforeAdmission?.()
    const inject = (text: string) => beforeAdmission
      ? owner.target.tryInjectSessionMessage(owner.deliveryKey, { ...message, text }, beforeAdmission)
      : owner.target.tryInjectSessionMessage(owner.deliveryKey, { ...message, text })
    let accepted: Awaited<ReturnType<typeof inject>>
    if (capability.surface === 'tui' && this.options.withDeferredMessages) {
      let typed: Awaited<ReturnType<typeof inject>> = false
      await this.options.withDeferredMessages(sessionId, message.text, async (text) => {
        typed = await inject(text)
        return typed === false
          ? { declined: true, requestId: '' }
          : { declined: false, requestId: typed === true ? message.id : typed.turnId }
      }, message.deferredDispatch === true)
      accepted = typed
    } else {
      accepted = await inject(message.text)
    }
    if (typeof accepted === 'object' && accepted.queued && !accepted.turnId) {
      throw new Error(
        `session injection for ${capability.providerId}×${capability.surface} returned queued without an admission identity`,
      )
    }
    return accepted
  }

  /**
   * 读者的注入口(agentUserId 只用于本机映射;解析出的 conversationId 才选择 provider 控制通道)。
   *
   * 路由判决归通道:'accepted' / 'not-live'(映射在、会话不 live)。返回 queued 却没有受理凭据时直接 THROW，
   * 防止把本机队列误报成送达。真基础设施错误照旧 THROW，next-tool-call 通道不需要投递点路由。
   */
  async injectForAgent(
    agentUserId: string,
    message: InboxUnitMessage,
  ): Promise<AgentInboxInjectionVerdict> {
    const result = await this.injectForAgentResult(agentUserId, message)
    return typeof result === 'string' ? result : result.verdict
  }

  /** Reader-facing admission result; native turn completion stays outside the reader/tick. */
  async injectForAgentWithCompletion(
    agentUserId: string,
    message: InboxUnitMessage,
  ): Promise<AgentInboxInjectionResult> {
    return this.injectForAgentResult(agentUserId, message)
  }

  queuesInbox(agentUserId: string): boolean {
    const owner = this.deliveryTargetFor(agentUserId)
    const sessionId = owner?.boundSessionIdByAgent(agentUserId)
    return !!owner && !!sessionId && inboxQueued(owner, sessionId)
  }

  private async injectForAgentResult(
    agentUserId: string,
    message: InboxUnitMessage,
  ): Promise<AgentInboxInjectionResult> {
    const mappedOwner = this.deliveryTargetFor(agentUserId)
    if (!mappedOwner) {
      throw new Error(`Agent ${agentUserId} has no local session-page runtime`)
    }
    // agentUserId 只用来找到 conversation;字节只经 conversation 键控的属主(❌ 拿按 agent 找到的那个顶替)。没有 ⇒
    // 'not-live',消息留在收件箱等下一次触发(reader 对 'not-live' 不动游标并 wake)。
    const sessionId = mappedOwner.boundSessionIdByAgent(agentUserId)
    if (!sessionId) return 'not-live'
    if (mappedOwner.enqueueInbox && inboxQueued(mappedOwner, sessionId)) {
      const completion = mappedOwner.enqueueInbox(sessionId, { text: message.text, agentUserId, sources: message.sources ?? [] })
      return { verdict: 'enqueued', completion }
    }
    const accepted = await this.injectIntoSession(sessionId, message, { route: 'agentInbox.injectForAgent', agentUserId })
    if (accepted === false) return 'not-live'
    // Typed in: its receipt is session-life's from here (the reader does not write it inside its pull).
    const owned = !!mappedOwner.recordTypedInbox && !!message.sources?.length
    if (owned) mappedOwner.recordTypedInbox!(sessionId, { text: message.text, agentUserId, sources: message.sources! })
    if (accepted === true) return owned ? { verdict: 'enqueued', completion: Promise.resolve() } : 'accepted'
    // Detached completion is deliberately outside the sender's admission contract. Consume
    // provider failures here so a rejected target turn cannot become an unhandled rejection.
    void accepted.completion.catch((error: unknown) => {
      deliveryLogger().error({
        agentUserId,
        messageId: message.id,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      }, 'session-page inbox provider completion failed after admission')
    })
    return { verdict: owned ? 'enqueued' : 'accepted', completion: accepted.completion }
  }

}

type SessionpageDeliveryBridgeOptions = {
  stopAgent?: (agentUserId: string) => Promise<void>
  // #7199 设备命令 agent.retire 的宿主实现(个人助理搬去了别的设备:拆运行时,❌ 删文件)。
  retireAgent?: NonNullable<AgentRuntimeBridge['retireAgent']>
  // #5276 —— 设备命令 agent.set_model 的宿主实现（校验 → 落本地 → 应用到活会话）。
  applyAgentModelSelection?: NonNullable<AgentRuntimeBridge['applyAgentModelSelection']>
  startAgentSession?: NonNullable<AgentRuntimeBridge['startAgentSession']>
  ensureAgentInstalled?: NonNullable<AgentRuntimeBridge['ensureAgentInstalled']>
  ensureSessionReady?: (
    sessionId: string,
    trigger: string,
  ) => Promise<{ status: 'ready' } | { status: 'failed'; error: string }>
  // spec agent-status-writer —— 这个 agent 的状态 = 宿主按 agent 的流里的读数(默认单例;注入只为单测)。
  agentStatus?: Pick<AgentStatusFeed, 'get' | 'subscribe'>
  /** The session queue's frozen inbox sources (session-life's session_pending_source). */
  claimedSessionSources?: (sessionId: string, messageIds: readonly string[]) => ReadonlyMap<string, boolean>
  /** gugu-dev#1708 An agent whose runtime is not started here (the retired personal assistant): its unread stays unread. */
  runtimeRetired?: (agentUserId: string) => Promise<boolean>
}

export function createSessionpageDeliveryBridge(
  localDelivery: SessionpageLocalDeliveryRouter,
  options: SessionpageDeliveryBridgeOptions = {},
): AgentRuntimeBridge {
  const statusFeed = options.agentStatus ?? agentStatusFeed
  return {
    ...(options.startAgentSession ? { startAgentSession: options.startAgentSession } : {}),
    ...(options.ensureAgentInstalled ? { ensureAgentInstalled: options.ensureAgentInstalled } : {}),
    create: async ({ agentUserId }) => {
      throw new Error(`Agent ${agentUserId} has no local session-page runtime`)
    },
    deliveryToolNames: agentUserId => localDelivery.deliveryTargetFor(agentUserId)?.deliveryToolNames ?? null,
    deliveryTiming: (agentUserId) => localDelivery.deliveryTimingForAgent(agentUserId),
    sessionArchival: (agentUserId) => localDelivery.sessionArchivalForAgent(agentUserId),
    sessionMessageRefused: (agentUserId, messageId, createdAt, cloudRevision) => localDelivery.sessionMessageRefusedForAgent(agentUserId, messageId, createdAt, cloudRevision),
    ...sessionpageDeliverySourceFields(localDelivery, options),
    queuesAgentInbox: (agentUserId: string) => localDelivery.queuesInbox(agentUserId),
    async injectAgentInbox(input) {
      await localDelivery.waitUntilReady()
      if (await options.runtimeRetired?.(input.agentUserId)) return { verdict: 'not-now' }
      const sessionId = localDelivery.sessionIdForAgent(input.agentUserId)
      if (sessionId && options.ensureSessionReady) {
        const ready = await options.ensureSessionReady(sessionId, 'chat-inbox')
        if (ready.status === 'failed') {
          deliveryLogger().error(
            { agentUserId: input.agentUserId, sessionId, error: ready.error },
            'platform credential recovery failed; inbox message remains unread',
          )
          return { verdict: 'not-now' }
        }
      }
      return localDelivery.injectForAgentWithCompletion(input.agentUserId, {
        id: randomUUID(),
        text: input.text,
        ...(input.sources ? { sources: input.sources } : {}),
      })
    },
    // Kick one shared host wake. Unread messages remain available for the next inbox trigger.
    // #4320 The sender kicks a wake without paying for cold boot. A failed wake logs loudly; unread work stays behind the cursor for the next nudge, turn end, or boot.
    wakeAgentSession: (agentUserId: string): void => {
      void localDelivery.wakeAgentSession(agentUserId).catch((error: unknown) => {
        deliveryLogger().error(
          {
            agentUserId,
            err: error instanceof Error ? error.message : String(error),
          },
          '会话唤醒失败:未读保持在云端游标后,下一个触发重踢(❌ 不回落其它引擎)',
        )
      })
    },
    // 这个 agent 此刻的读数只有一个来源:状态写入者 → 宿主按 agent 的流。❌ 再取传输自己的回合追踪做「或」。
    agentStatus: (agentUserId: string) => statusFeed.get(agentUserId)?.reading ?? null,
    lastInteractedAt: (agentUserId: string) => statusFeed.get(agentUserId)?.lastInteractedAt ?? null,
    // #3938 The model the agent's card names: the same per-agent entry, so a change is announced by the same listener.
    modelName: (agentUserId: string) => statusFeed.get(agentUserId)?.modelName ?? null,
    recentActionsForAgent: agentUserId => localDelivery.deliveryTargetFor(agentUserId)?.recentActionsForAgent?.(agentUserId) ?? null,
    // 读数变了就宣告一次,宿主据此立刻发布 presence。
    onAgentStatusChanged: (listener: (agentUserId: string) => void) => statusFeed.subscribe((agentUserId) => listener(agentUserId)),
    async stop({ agentUserId }) {
      // An unmapped agent is already stopped. A mapped session needs the host to stop its process.
      if (!localDelivery.deliveryTargetFor(agentUserId)) return
      if (!options.stopAgent) throw new Error(`Session-page stop handler is unavailable for Agent ${agentUserId}`)
      await options.stopAgent(agentUserId)
    },
    ...(options.retireAgent ? { retireAgent: options.retireAgent } : {}),
    // #5276 不像 stop 那样「没映射就当成功」：模型选择要落成事实，宿主没接这一格就是没人能落，响亮。
    ...(options.applyAgentModelSelection
      ? { applyAgentModelSelection: options.applyAgentModelSelection }
      : {}),
  }
}

function sessionpageDeliverySourceFields(
  localDelivery: SessionpageLocalDeliveryRouter,
  options: Pick<SessionpageDeliveryBridgeOptions, 'claimedSessionSources'>,
): Pick<AgentRuntimeBridge, 'claimedInboxSources'> {
  return {
    // 读者的注入口:等 persisted owner 恢复完成再解析映射,启动窗口不会把「还没重注册」误判成 not-live
    // 后又立即唤醒一个其实活着的会话。
    ...(options.claimedSessionSources ? {
      claimedInboxSources: (agentUserId: string, messageIds: readonly string[]): ReadonlyMap<string, boolean> => {
        const sessionId = localDelivery.sessionIdForAgent(agentUserId)
        return sessionId ? options.claimedSessionSources!(sessionId, messageIds) : new Map()
      },
    } : {}),
  }
}
