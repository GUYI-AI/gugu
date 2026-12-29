import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { Settlement } from '@gugu/session-core/session-record/contract'
import { TimelineSyncTiming } from '@/session/shared/lib/ipc/timeline-sync-timing'
import { link } from '@/lib/connection/link'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { createHeldTurnReader } from './folded-pages'
import type { AgentWatchTimeline } from './agent-watch-store'
import { forgetSessionStream, hydrateCachedTimeline, initialSessionStream, sessionStreamKey, sessionStreams, updateSessionStream, writeCachedTimeline, type SessionStreamState } from './timeline-cache'
import { initialFollow, step, type Effect, type Failure, type Follow, type FollowEvent } from './timeline-follow'
import { recoverTimelineRead } from './timeline-read-recovery'
import type { SessionpageTimelineClient } from './use-timeline-session'

/**
 * A session's stream: the one copy of its timeline in this window, read from its machine and followed, shared by every
 * page showing it (the timeline page, the peek view, a question card, the desktop session page). A reader that comes
 * after another continues from the copy that one held, ❌ reads the first page again.
 *
 * What is read when, and what a result does to the copy, is `timeline-follow`'s `step`. This file is its shell: it
 * turns a client's answers and pushes into events, carries out the effects, and writes the state to `sessionStreams`.
 */

/**
 * What following a session's stream asks of its machine: pages and how they come, the subscription and its pushes, the
 * link, and whether a copy is kept. A session on this computer and one on another machine differ in this client only.
 */
export type TimelineStreamClient = Pick<SessionpageTimelineClient, 'pages' | 'keeps' | 'fetchSnapshot' | 'fetchAfter' | 'fetchOlder' | 'subscribeSession'
  | 'unsubscribeSession' | 'subscribeSessionEvents' | 'subscribeSessionErrors' | 'onLinkChange' | 'reconcileOnSubscribe'>
type FollowParams = { client: TimelineStreamClient; deviceId: string; sessionId: string; enabled: boolean }

/** Where a stream's copy stays between visits: the local store for a line that keeps one, nowhere for one that does not. */
type Copies = {
  first: (key: StreamKey) => SessionStreamState
  stored: (key: StreamKey) => Promise<AgentWatchTimeline | null>
  keep: (key: StreamKey, timeline: AgentWatchTimeline) => void
}
type StreamKey = { deviceId: string; sessionId: string }
const kept: Copies = { first: initialSessionStream, stored: hydrateCachedTimeline, keep: writeCachedTimeline }
const unkept: Copies = { first: () => initialSessionStream(null), stored: async () => null, keep: () => undefined }

const timelineLog = rendererLogger('agent-watch/timeline')

export function newLocalId(): string {
  const browser: { crypto?: { randomUUID?: Crypto['randomUUID'] } } = globalThis
  const randomUUID = browser.crypto?.randomUUID
  if (typeof randomUUID !== 'function') throw new Error('crypto.randomUUID is required to mint a sessionpage subscription / pending-send id')
  return randomUUID.call(browser.crypto)
}

/** 设备接口报的错带 code(跨 bundle 时 instanceof 不可靠,按形状认)。 */
export function rpcErrorCode(err: unknown): string | null {
  const code = err && typeof err === 'object' && 'code' in err ? err.code : null
  return typeof code === 'string' ? code : null
}

const failureOf = (err: unknown): Failure => ({ message: messageForUser(err), code: rpcErrorCode(err) })

/** One follow of a session's host stream, shared by every page showing it (ref-counted); writes `sessionStreams`. */
type SessionFollow = {
  params: FollowParams
  followers: number
  timing?: TimelineSyncTiming
  /** The mounted label can span several attempts, each with its own request timing. */
  labelShownAt?: number
  copies: Copies
  /** Hear a held turn's whole read fail: every page showing the stream. */
  readFailed: Set<(error: unknown) => void>
  state: () => Follow
  dispatch: (event: FollowEvent) => void
  catchUp: () => Promise<void>
  older: (until?: string) => Promise<TranscriptTurn[]>
  fillHeld: (itemId: string) => void
  dispose: () => void
}
// One follow per session stream (the entry it writes): ❌ per client object or `enabled`.
const follows = new Map<string, SessionFollow>()

function createFollow(first: FollowParams): SessionFollow {
  const { deviceId, sessionId } = first
  const key = { deviceId, sessionId }
  const id = sessionStreamKey(key)
  const copies = first.client.keeps ? kept : unkept
  let state = initialFollow(newLocalId(), sessionStreams.get()[id] ?? copies.first(key), { reconcileOnSubscribe: first.client.reconcileOnSubscribe })
  /** What a run holds open: its push listeners, its one retry, its reads. Released when the run ends. */
  const runs = new Map<number, { abort: AbortController; release: Array<() => void>; listening: boolean; retry?: ReturnType<typeof setTimeout> }>()
  const runOf = (run: number) => {
    let held = runs.get(run)
    if (!held) runs.set(run, (held = { abort: new AbortController(), release: [], listening: false }))
    return held
  }
  const caughtUp: Array<() => void> = []
  const olderReads = new Map<string, Promise<TranscriptTurn[]>>()

  const follow: SessionFollow = {
    params: first, followers: 0, copies, readFailed: new Set(),
    state: () => state,
    dispatch: (event) => {
      const timing = !state.synced ? follow.timing : undefined
      const entered = timing ? performance.now() : 0
      const next = step(state, event)
      const shown = state.stream
      state = next.state
      // The reducer decides which event actually caught up. A transport receipt alone cannot end this span.
      let applied
      if (timing && state.synced) {
        if (event.kind === 'pushed') applied = timing.finish(event.result.ok ? 'delta' : 'reset', entered)
        if (event.kind === 'subscribed') applied = timing.finish('current', entered)
        if (event.kind === 'after') applied = timing.finish('after', entered)
      }
      if (state.stream !== shown) updateSessionStream(key, state.stream)
      if (applied) timelineLog.info(applied, 'cached timeline applied')
      if (timing && (state.dropped || state.closed || state.stream.link === 'lost')) timing.stop()
      for (const effect of next.effects) carryOut(effect)
      if (!state.reading) for (const done of caughtUp.splice(0)) done()
    },
    catchUp: () => {
      follow.dispatch({ kind: 'catchUp' })
      return state.reading ? new Promise((resolve) => { caughtUp.push(resolve) }) : Promise.resolve()
    },
    // 基准是手里**最早那一轮的 id**(❌ 不是下标:两次请求之间那一轮可能被分叉掉,下标会指到另一轮上去)。
    older: (until) => {
      const pinned = state.stream.timeline
      const oldest = pinned.turns.at(0)
      if (!pinned.hasOlder || !oldest) return Promise.resolve([])
      const epoch = pinned.cursor?.epoch ?? null
      const asked = `${epoch}\u0000${oldest.id}`
      const { client } = follow.params
      const reading = olderReads.get(asked) ?? client.fetchOlder(deviceId, sessionId, oldest.id, client.pages.older, client.pages.lean, until).then((page) => {
        const held = new Set(state.stream.timeline.turns.map((turn) => turn.id))
        follow.dispatch({ kind: 'older', oldest: oldest.id, epoch, page })
        return state.stream.timeline.turns.filter((turn) => !held.has(turn.id))
      }).finally(() => { olderReads.delete(asked) })
      olderReads.set(asked, reading)
      return reading
    },
    fillHeld: createHeldTurnReader({
      scope: () => ({ run: state.run, epoch: state.stream.timeline.cursor?.epoch ?? null, closed: state.closed }),
      pages: {
        snapshot: (limit) => follow.params.client.fetchSnapshot(deviceId, sessionId, limit),
        older: (beforeTurnId, limit) => follow.params.client.fetchOlder(deviceId, sessionId, beforeTurnId, limit),
      },
      turns: () => state.stream.timeline.turns,
      land: (whole) => follow.dispatch({ kind: 'held', whole }),
      failed: (error) => { for (const failed of [...follow.readFailed]) failed(error) },
    }),
    dispose: () => {
      follow.dispatch({ kind: 'close' })
      stopLink()
      stopBack()
      document.removeEventListener('visibilitychange', onVisible)
      // Its link, phase and error were this follow's (❌ the next open's first frame).
      forgetSessionStream(key)
    },
  }

  const answer = <T>(run: number, asked: Promise<T>, landed: (value: T) => FollowEvent, failed: 'loadFailed' | 'afterFailed') => {
    void asked.then((value) => follow.dispatch(landed(value)), (err: unknown) => follow.dispatch({ kind: failed, run, failure: failureOf(err) }))
  }
  const carryOut = (effect: Effect): void => {
    const { client } = follow.params
    const { lean } = client.pages
    switch (effect.kind) {
      case 'hydrate': {
        const { run, budgetMs } = effect
        const stored = copies.stored(key)
        const within = budgetMs === null ? stored : Promise.race([stored, new Promise<null>((resolve) => setTimeout(resolve, budgetMs, null))])
        void within.then((timeline) => follow.dispatch({ kind: 'hydrated', run, stored: timeline }))
        return
      }
      case 'snapshot':
        return answer(effect.run, client.fetchSnapshot(deviceId, sessionId, client.pages.first, lean), (snapshot) => ({ kind: 'snapshot', run: effect.run, snapshot }), 'loadFailed')
      case 'subscribe': {
        const { run, subscriptionId, cursor } = effect
        const held = runOf(run)
        // 先挂监听再发 subscribe:反过来的话,宿主在应答与挂监听之间推的那一批没人收。
        if (!held.listening) {
          held.listening = true
          held.release.push(client.subscribeSessionEvents(deviceId, subscriptionId, (result) => follow.dispatch({ kind: 'pushed', run, result })))
          held.release.push(client.subscribeSessionErrors(deviceId, subscriptionId, (err) => follow.dispatch({ kind: 'hostEnded', run, failure: failureOf(err) })))
        }
        if (!state.synced && state.stream.timeline.turns.length && client.keeps && !client.reconcileOnSubscribe) {
          follow.timing = new TimelineSyncTiming(subscriptionId)
        }
        return answer(run, client.subscribeSession(deviceId, sessionId, subscriptionId, cursor, lean), (reply) => ({ kind: 'subscribed', run, current: reply?.current === true }), 'loadFailed')
      }
      case 'unsubscribe': {
        follow.timing?.stop()
        follow.timing = undefined
        const held = runs.get(effect.run)
        runs.delete(effect.run)
        held?.abort.abort()
        clearTimeout(held?.retry)
        for (const release of held?.release ?? []) release()
        // 退订是尽力而为:页面已经走了,退订失败只会让宿主多推一会儿给没人听的 subscriptionId。
        void client.unsubscribeSession(deviceId, effect.subscriptionId).catch(() => undefined)
        return
      }
      case 'after': {
        const { run, cursor } = effect
        // 会自己好的读失败按既有退避自动补几次,耗尽才报;期间不把重试按钮留给用户。
        return answer(run, recoverTimelineRead(() => client.fetchAfter(deviceId, sessionId, cursor, lean), runOf(run).abort.signal),
          (result) => ({ kind: 'after', run, asked: cursor, result }), 'afterFailed')
      }
      case 'timer': {
        const held = runOf(effect.run)
        clearTimeout(held.retry)
        held.retry = setTimeout(() => {
          if (!effect.seen || document.visibilityState === 'visible') follow.dispatch({ kind: 'retry', run: effect.run })
        }, effect.ms)
        return
      }
      case 'keep':
        // 走之前把手里这份存下来:下次进来第一帧就有东西。
        return copies.keep(key, effect.timeline)
      case 'note':
        return timelineLog[effect.level](effect.fields, effect.message)
    }
  }

  // 窗口断了:标断开;又通了:那台机器已经拆了这条订阅(订阅跟着窗口生灭),整个重来 —— 手里有游标就只重订 + 补差量。
  const stopLink = first.client.onLinkChange(deviceId, (open) => follow.dispatch({ kind: 'link', open }))
  // The network is back: a subscription the host dropped meanwhile is taken again, and a read that failed is asked again.
  const stopBack = link.onReadAgain(() => { if (state.dropped || state.catchUpFailed) void follow.catchUp() })
  const onVisible = () => { if (document.visibilityState === 'visible') void follow.catchUp() }
  document.addEventListener('visibilitychange', onVisible)
  return follow
}

/**
 * Follow a session's host stream from one more page. `readFailed` hears a held turn's whole read fail.
 * 三条路都汇进同一个 reducer(见 agent-watch-store):① 进入时的整份快照 ② 订阅推来的增量 ③ 重连 / 回前台后拿 cursor
 * 调 after 补的那一段。❌ 不为「重连」另写一套合并逻辑 —— 两套合并必然分叉,而分叉的症状是消息重复或缺一段。
 */
export function followSessionStream(params: FollowParams, readFailed: (error: unknown) => void = () => undefined) {
  const id = sessionStreamKey(params)
  let follow = follows.get(id)
  if (!follow) {
    follows.set(id, (follow = createFollow(params)))
    follow.dispatch({ kind: 'start', live: params.enabled })
  } else if (params.enabled && !follow.params.enabled) {
    // A page that can reach the machine joins one that could not: the follow reads now (❌ stays on the cached picture).
    follow.params = params
    follow.dispatch({ kind: 'start', live: true })
  }
  const active = follow
  active.followers += 1
  active.readFailed.add(readFailed)
  return {
    detach: () => {
      active.readFailed.delete(readFailed)
      if (--active.followers > 0) return
      follows.delete(id)
      active.dispose()
    },
    /** Ask now for what came after the cursor (a revert, read at once); settles when it has landed or failed. */
    catchUp: () => active.catchUp(),
    /**
     * Reads the page before the oldest turn held into the stream; resolves with the turns it added (none at the top, or
     * when it no longer fits). `until`: a turn far above, or a message in it. A host that knows the word answers with
     * everything back to that turn, as much as it sends at once; one that does not answers with the page before.
     */
    older: (until?: string) => active.older(until),
    /** A row of a turn sent folded came on screen from behind a fold: read that turn whole (`folded-pages`). */
    fillHeld: (itemId: string) => active.fillHeld(itemId),
    /** Keeps the copy held now (a page that shows a stream as it grows asks on its own beat). */
    keep: () => active.copies.keep(params, active.state().stream.timeline),
    /** The host's own word on a settlement (an answer's reply), merged in. */
    settled: (settlement: Settlement) => active.dispatch({ kind: 'settled', settlement }),
    /** Read again from the host; `fresh` reads a snapshot whatever is held. */
    restart: (fresh = false) => active.dispatch({ kind: 'start', live: active.params.enabled, fresh }),
  }
}

/** A cached conversation is readable while its subscription checks the cursor or delivers a newer tail. */
export function syncingCachedTimeline(key: StreamKey, streams: ReturnType<typeof sessionStreams.get>): boolean {
  const stream = streams[sessionStreamKey(key)]
  return stream?.phase === 'ready' && stream.timeline.turns.length > 0 && stream.link !== 'lost' && !stream.error && !sessionStreamSynced(key)
}

/** Only the mounted status counts. A disconnect, tab close or error is not a successful dismissal. */
export function timelineLabelCommitted(key: StreamKey, shown: boolean): void {
  const follow = follows.get(sessionStreamKey(key))
  if (!follow) return
  const now = performance.now()
  if (shown) {
    follow.labelShownAt ??= now
    return
  }
  const { timing, labelShownAt } = follow
  follow.labelShownAt = undefined
  const { stream } = follow.state()
  if (labelShownAt !== undefined && timing?.applied !== undefined && stream.link !== 'lost' && !stream.error) {
    timelineLog.info({ round: timing.round, shownMs: now - labelShownAt, applyToHideMs: now - timing.applied }, 'cached timeline label removed')
  }
}

/** The copy held of this session was reconciled with its machine: only then is a row not in it known to be new. */
function sessionStreamSynced(key: { deviceId: string; sessionId: string }): boolean {
  return follows.get(sessionStreamKey(key))?.state().synced === true
}
