import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  LeanPage,
  RecordCursor,
  SettlementResponse,
  SessionpageSessionRespondRequest,
  SessionpageSessionRespondResult,
  TimelineAfterResult,
  TimelineOlderResult,
  TimelineSnapshot,
} from '@gugu/session-core/session-record/contract'
import type { AgentWatchTimeline } from './agent-watch-store'
import type { TimelinePages } from './folded-pages'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { followSessionStream, newLocalId, rpcErrorCode } from './session-stream'
import { initialSessionStream, sessionStreamKey, sessionStreams, type AgentWatchPhase, type TimelineLink } from './timeline-cache'
import { useSelect } from '@/lib/selectStore'
import { dismissNotice, notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { translateSessionMessage } from '@renderer/localization/locale-store'

/** 读写**另一台机器**上一条会话所需的那几问(手机用 sessionpage-rpc.ts 那一组;单测换成假的)。 */
export type SessionpageTimelineClient = {
  /** How this line's pages come (`TimelinePages`): what the session's stream asks for. */
  readonly pages: TimelinePages
  /** A copy of what was read stays for the next visit (in memory and the local store): the first frame without a read. */
  readonly keeps: boolean
  /** `lean`: the form of the page (`folded-pages`); a whole page when absent. */
  fetchSnapshot(deviceId: string, sessionId: string, limit?: number, lean?: LeanPage): Promise<TimelineSnapshot>
  /** `lean` on after / subscribe: the form of the snapshot a reset answer carries (`folded-pages`). */
  fetchAfter(deviceId: string, sessionId: string, cursor: RecordCursor, lean?: LeanPage): Promise<TimelineAfterResult>
  fetchOlder(deviceId: string, sessionId: string, beforeTurnId: string, limit?: number, lean?: LeanPage, until?: string): Promise<TimelineOlderResult>
  subscribeSession(deviceId: string, sessionId: string, subscriptionId: string, cursor: RecordCursor | null, lean?: LeanPage): Promise<{ subscriptionId: string; current: boolean } | void | null>
  unsubscribeSession(deviceId: string, subscriptionId: string): Promise<unknown>
  subscribeSessionEvents(deviceId: string, subscriptionId: string, onResult: (result: TimelineAfterResult) => void): () => void
  /** The host ended a subscription it could not read on for, and why. */
  subscribeSessionErrors(deviceId: string, subscriptionId: string, onError: (error: unknown) => void): () => void
  /** The cached cursor can be reconciled over a request independent of the subscription window. */
  reconcileOnSubscribe?: boolean
  /** 到那台机器的窗口断了 / 又通了。又通 = 那边已拆了这条窗口上的订阅,要重订。 */
  onLinkChange(deviceId: string, cb: (open: boolean) => void): () => void
  cancelSessionTurn(deviceId: string, sessionId: string): Promise<{ cancelled: boolean }>
  respondToSettlement(deviceId: string, input: SessionpageSessionRespondRequest): Promise<SessionpageSessionRespondResult>
  /** 运行时说还在跑的后台命令(`null` = 没报、不筛);老版本电脑没有这条路由会抛。 */
  fetchBackgroundTasks?(deviceId: string, sessionId: string): Promise<{ runningCommandTaskIds: string[] | null }>
  /** 停一个后台任务(命令给 asyncTaskId,子智能体给派它的 tool_use id)。 */
  stopBackgroundTask?(deviceId: string, sessionId: string, stopId: string): Promise<{ stopped: true }>
}

/** A new session's first prompt and the client message id its create request gave it. */
export type FirstPrompt = { id: string; text: string; sentAt: number }

export type { AgentWatchPhase } from './timeline-cache'

export type AgentWatchSession = {
  timeline: AgentWatchTimeline
  phase: AgentWatchPhase
  /** 打不开时的原因原文(fail loud,❌ 改写成「失败」)。 */
  /** 读时间线失败。整页级:时间线可能压根没有。 */
  error: string | null
  /** 动作(停止/回答)失败。时间线是好的,❌ 别说成「打不开时间线」。 */
  actionError: string | null
  /** 还在 loading,且是在等那台机器写下记录的第一行(新会话的常态),不是普通的「正在读取」。 */
  waitingForRecord: boolean
  dismissActionError: () => void
  reload: () => void
  /** 往前翻更早的轮（懒加载）。手里一轮都没有时是空操作。 */
  loadOlder: () => Promise<void>
  /** A row of a folded page came on screen from behind a fold: read its turn whole (`folded-pages`). */
  fillHeld: (itemId: string) => void
  /** The new session's first prompt while its machine has not reported it (`firstPromptEchoed`). */
  pendingFirstPrompt: FirstPrompt | null
  respond: (input: SettlementResponse) => Promise<SessionpageSessionRespondResult>
  respondingItemId: string | null
  /** 停掉正在飞的一轮(桌面端同一条取消口)。受理即返回;是否真停了看时间线结算。 */
  cancel: () => Promise<void>
  cancelling: boolean
  link: TimelineLink
  /** 最近一次读失败的错误码(太旧 / 会话没了这类要换说法);传输层失败是 null。 */
  errorCode: string | null
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * Whether the machine has reported a new session's first prompt, in its record or its queue: by any user line of its
 * own, or a delivery that quotes it (a delivery without the words came from elsewhere and leaves the prompt on screen).
 */
export function firstPromptEchoed(turns: readonly TranscriptTurn[], queued: AgentWatchTimeline['queuedPrompts'], text: string): boolean {
  const lines = [...turns.flatMap(turn => turn.items.flatMap(item => item.kind === 'message' && item.role === 'user' ? [item.text] : [])),
    ...queued.map(prompt => prompt.text)]
  return lines.some(line => readDeliveryEnvelope(line) === null || flat(line).includes(flat(text)))
}

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const code = rpcErrorCode(err)
  return code ? `${message} (${code})` : message
}

/** 打开一台机器上的一条会话:它的会话流(`session-stream`:先快照、再订阅、断线只补缺口),加这一页自己的回答与取消。 */
export function useTimelineSession(
  client: SessionpageTimelineClient,
  /** 回答者标识,进 `Settlement.resolvedBy`,只用于显示「已在某端回答」(哪一端答的,不是设备 id)。 */
  responderId: string,
  deviceId: string | null,
  sessionId: string | null,
  enabled: boolean,
  /**
   * 刚建的会话:建它时带的那句,机器已受理。记录里那一行到之前先画出来,到了就让位。
   * `id` 是建会话请求里给它铸的那个(宿主以它收下首句):乐观那一行、待发行、原生消息是同一个身份(#2296)。
   */
  firstPrompt?: FirstPrompt,
): AgentWatchSession {
  /*
   * 会话流 store / 内存里有上次看到的那一份就拿它当**初值**:第一帧就是完整的时间线。❌ 先画一帧空线程、再在 follow 里换上 ——
   * 那一帧(真机几百 ms)里写的是「Nothing in this task yet」,随后整段历史从透明淡入、再跳到底:
   * owner 10-12「进运行中的任务页,一进去就颤两下」。follow 里那次读照旧,换会话时靠它。
   */
  const streamKey = useMemo(() => (deviceId && sessionId ? { deviceId, sessionId } : null), [deviceId, sessionId])
  const followed = useSelect(sessionStreams, (map) => (streamKey ? map[sessionStreamKey(streamKey)] : undefined), Object.is)
  const initial = useMemo(() => initialSessionStream(streamKey), [streamKey])
  const { timeline, phase, error, link, errorCode, waitingForRecord } = followed ?? initial
  // 动作失败与读失败分开存:两者的标题、位置、能做的补救都不是一回事 ——
  // 动作失败时时间线好端端在那儿,套上「打不开时间线 + 重新读取」是在骗人。
  const [actionError, setActionError] = useState<string | null>(null)
  // 首句按会话存(`key`):换了会话,上一条会话的那句在渲染时就不认,❌ 靠 effect 事后清 —— 那样会在新会话里闪一帧。
  const pendingKey = `${deviceId ?? ''}/${sessionId ?? ''}`
  const [unechoed, setUnechoed] = useState(() => firstPrompt ? { key: pendingKey, prompt: firstPrompt } : null)
  const [respondingItemId, setRespondingItemId] = useState<string | null>(null)

  // What the timeline holds now, for a callback that outlives its render.
  const timelineRef = useRef(timeline)
  timelineRef.current = timeline
  // The stream this page follows; null between follows (no session, or the effect below not run yet).
  const stream = useRef<ReturnType<typeof followSessionStream> | null>(null)
  // A failed page above the timeline is not a failed send. Retire only its own notice on recovery or detach.
  const olderNotice = useRef<string | null>(null)
  const clearOlderNotice = useCallback(() => {
    if (olderNotice.current) dismissNotice(olderNotice.current)
    olderNotice.current = null
  }, [])
  const reload = useCallback(() => stream.current?.restart(), [])

  useEffect(() => {
    if (!deviceId || !sessionId) return
    const reader = followSessionStream({ client, deviceId, sessionId, enabled }, (err) => setActionError(describe(err)))
    stream.current = reader
    return () => {
      if (stream.current === reader) stream.current = null
      clearOlderNotice()
      reader.detach()
    }
  }, [client, deviceId, sessionId, enabled, clearOlderNotice])

  /*
   * 边看边存。**防抖**:一条流式消息每秒推好几次,每次都整份序列化 + 写库
   * 会把这点开销叠成卡顿 —— 那正是这一批要消灭的那种卡。
   * 流结束时的最后一次存由会话流自己做(`session-stream` 的 keep,不依赖这个定时器还没烧完)。
   */
  useEffect(() => {
    if (!timeline.cursor || timeline.turns.length === 0) return
    const timer = setTimeout(() => stream.current?.keep(), 1_500)
    return () => clearTimeout(timer)
  }, [timeline])

  /** 懒加载更早的轮。翻不动了由宿主报 hasOlder=false，界面据此收起入口。 */
  const loadOlder = useCallback(async (until?: string) => {
    const reader = stream.current
    if (!reader || !enabled) return
    try {
      await reader.older(until)
      // A page that came back short of turns the host let go (`olderLost`) is no recovery: its notice stays.
      if (stream.current === reader && !timelineRef.current.olderLost) clearOlderNotice()
    } catch (err) {
      if (stream.current !== reader) return
      olderNotice.current ??= `timeline-older:${newLocalId()}`
      notify({ key: olderNotice.current, tier: 'error', title: translateSessionMessage('transcript.condition.historyFailed'), description: messageForUser(err) })
    }
  }, [enabled, clearOlderNotice])

  // Turns above were let go by the host, its store having failed (`olderLost`): the history is missing, not ended, and
  // says so as a failed older read does, until the session is opened again and a snapshot holds them.
  useEffect(() => {
    if (!timeline.olderLost) return
    olderNotice.current ??= `timeline-older:${newLocalId()}`
    notify({ key: olderNotice.current, tier: 'error', title: translateSessionMessage('transcript.condition.historyFailed') })
  }, [timeline.olderLost])

  // 回显到了就在**渲染时**让位(派生,❌ 等下面那个 effect:那样记录里那一行与乐观那一行会同屏一帧);
  // effect 只负责把它记住,之后时间线整份重来也不再画回来。
  const ownPrompt = unechoed?.key === pendingKey ? unechoed.prompt : null
  const echoed = useMemo(() => !!ownPrompt && firstPromptEchoed(timeline.turns, timeline.queuedPrompts, ownPrompt.text),
    [ownPrompt, timeline.turns, timeline.queuedPrompts])
  useEffect(() => { if (echoed) setUnechoed(null) }, [echoed])
  const pendingFirstPrompt = echoed ? null : ownPrompt

  const [cancelling, setCancelling] = useState(false)
  const cancel = useCallback(async () => {
    if (!deviceId || !sessionId) return
    setCancelling(true)
    setActionError(null)
    try {
      await client.cancelSessionTurn(deviceId, sessionId)
    } catch (err) {
      // 停不下来就说停不下来,❌ 把按钮按灰当作已停:是否真停了以时间线结算为准。
      setActionError(describe(err))
    } finally {
      setCancelling(false)
    }
  }, [client, deviceId, sessionId])

  const respond = useCallback(async (input: SettlementResponse) => {
    if (!deviceId || !sessionId) throw new Error('No session is available to answer this question')
    setRespondingItemId(input.itemId)
    setActionError(null)
    try {
      const result = await client.respondToSettlement(deviceId, { ...input, conversationId: sessionId, by: responderId })
      // 抢跑成功与失败都带回**那条权威结算**:失败时它是别人先答下的那条,
      // 端上据此显示「已在某端回答」。所以这里不分支,直接并进去。
      stream.current?.settled(result.settlement)
      return result
    } catch (err) {
      setActionError(describe(err))
      throw err
    } finally {
      setRespondingItemId(null)
    }
  }, [client, responderId, deviceId, sessionId])

  const dismissActionError = useCallback(() => setActionError(null), [])
  // A row of a turn this page was sent folded came on screen from behind a fold: read that turn whole (`folded-pages`).
  const fillHeld = useCallback((itemId: string) => stream.current?.fillHeld(itemId), [])
  return {
    timeline, phase, error, actionError, dismissActionError, waitingForRecord,
    reload, loadOlder, fillHeld, pendingFirstPrompt, respond, respondingItemId, cancel, cancelling,
    link, errorCode,
  }
}
