import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal, type CapturedUnreadEntry, type ConversationOpening } from '@/lib/chatUnreadLocator'
import { callStops, callStopsAhead, startCallStops, takeCallStop, withLiveCalls, type CallStopCursor } from '@/lib/messages/callStopCursor'
import { watchLiveCalls } from '@/lib/messages/liveCalls'
import { openingCalls } from '@/lib/messages/openingCalls'
import { isAppActive, useAppActive } from '@/lib/onScreenChat'
import { useReplica, valueOf } from '@/lib/replica'
import { readMainMessageAt } from '@/store/chatWindowPublication'
import { messageRowElement } from './messageAlbum'
import { observeRowPlacement, type RowPlacement } from './messageSeen'

export type MentionJumpScope = {
  accountId: string | null | undefined
  /** The main line is the one drawn here. */
  presented: boolean
}
type Input = MentionJumpScope & {
  chatId: string | null | undefined
  /** This opening: what the list had read as it opened, and its generation. */
  conversationOpening: ConversationOpening | null | undefined
  /** This opening's first unread, for the plain pill: the ×, and the stops, end it too. */
  entry: CapturedUnreadEntry | null | undefined
  messages: readonly MessageItem[]
  isAtBottomRef: RefObject<boolean>
  /** The list has landed where this opening puts it: rows passing by before that are not seen. */
  landed: boolean
  scrollerRef: RefObject<HTMLElement | null>
  onError: (error: unknown) => void
}

/**
 * What the 「↑ New messages」 pill shows while calls are left: how many, and whether reaching the next moves down (it does not start above the view). `count`
 * null: the server has not answered for this opening's calls, and no pill is drawn (neither a number nor the plain one).
 */
export type MentionPill = { count: number | null; below: boolean; busy: boolean; onJump: () => void; onDismiss: () => void }

/** The cursor of each conversation's latest opening, kept while its panel is unmounted (@@@call-stop-cursor). */
const openingCursors = new Map<string, CallStopCursor>()
const noOpening: ConversationOpening = { chatId: '', generation: 0, readThrough: null }
/** How many panels show each conversation. A call landing on a conversation shown is its panel's to take (it may land in
 * view and be read there); one landing while none is mounted joins the kept cursor, so the panel back finds it. */
const mountedChats = new Map<string, number>()
let keepingUnmountedCalls = false
function keepUnmountedCalls() {
  if (keepingUnmountedCalls) return
  keepingUnmountedCalls = true
  watchLiveCalls((calls) => {
    for (const [chatId, cursor] of openingCursors) if (!mountedChats.get(chatId)) openingCursors.set(chatId, withLiveCalls(cursor, calls))
  })
}

/**
 * The calls of one opening of a conversation, stepped through from the 「↑ New messages」 pill (@@@call-stop-cursor): the
 * server's calls after what the list had read as it opened (@@@opening-calls), and the ones that land while it is
 * open unless they land in view. Until the server answers there is no pill. Each press goes to the next of them in order.
 * Only a call seen on screen stops being one, or the pill's × ends them all (and the entry): reaching the bottom does not,
 * however it got there (a scroll, a send or reply taking the list down, 「back to latest」). Jumping does not run the
 * first-unread window/commit path: that path writes the read watermark.
 */
export function useMentionJump(input: Input) {
  const { accountId, chatId, conversationOpening, entry, messages, presented, isAtBottomRef, landed, scrollerRef, onError } = input
  const [cursor, setCursor] = useState<CallStopCursor | null>(null)
  const [busy, setBusy] = useState(false)
  const [below, setBelow] = useState(false)
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  const presentedRef = useRef(presented)
  presentedRef.current = presented

  // Another conversation starts empty; each opening starts from what the list had read as it opened. The stops outlive
  // the entry: the pill's first unread consumes it once seen. The panel mounted again in the same opening takes the
  // opening's cursor back (what was seen, the ×); entering again is a new generation and starts afresh.
  const { chatId: openingChat, generation, readThrough } = conversationOpening && conversationOpening.chatId === chatId ? conversationOpening : noOpening
  useEffect(() => { setCursor(chatId ? startCallStops(chatId, null) : null) }, [chatId])
  useMountedChat(chatId)
  useEffect(() => {
    if (!openingChat) return
    const kept = openingCursors.get(openingChat)
    setCursor(kept && kept.generation === generation ? kept : startCallStops(openingChat, readThrough, generation))
  }, [openingChat, generation, readThrough])
  useEffect(() => { if (cursor && cursor.generation) openingCursors.set(cursor.chatId, cursor) }, [cursor])
  const answer = useOpeningAnswer(cursor, messages)
  // A render can come before the effects above catch up with another conversation or a new opening: it draws nothing of
  // the one before.
  const current = !!cursor && cursor.chatId === chatId && (!conversationOpening || conversationOpening.chatId !== chatId || conversationOpening.generation === cursor.generation)
  const stops = current ? callStops(cursor, answer) : null
  useEffect(() => watchLiveCalls((calls) => {
    // A call landing at the bottom I am reading is seen as it lands: taken like any call seen on screen, so the
    // opening's answer, read again later, does not bring it back.
    const seen = presentedRef.current && isAtBottomRef.current && isAppActive()
    setCursor(current => current && (seen ? calls.reduce((cursor, call) => call.chatId === cursor.chatId ? takeCallStop(cursor, call.seq) : cursor, current)
      : withLiveCalls(current, calls)))
  }), [isAtBottomRef])

  // × ends this opening's stops, not the opening: the cursor keeps its generation, so calls landing after it still count.
  const dismiss = useCallback(() => {
    setCursor(current => current && startCallStops(current.chatId, null, current.generation))
    settleRef.current = null
    entry?.consume()
  }, [entry])

  // Each stop ahead whose row is seen on screen stops being one, as a read is taken: on screen while the app is in front,
  // however it got there (the opening landing on it, a scroll, rows around it changing). The next stop's placement also
  // says which way the pill points. A stop counts once it has been placed: the opening's first count waits for every stop
  // (and so for the list to land), a stop on screen as it lands is never counted for a frame, and a later one joins when
  // placed instead of hiding the pill meanwhile.
  const appActive = useAppActive()
  const stop = stops?.[0]
  const ahead = callStopsAhead(current ? cursor : null, answer, messages, accountId).join(' ')
  const opening = cursor?.opening ?? null
  const placedRef = useRef<{ opening: object | null; seqs: Set<number>; drawn: boolean }>({ opening: null, seqs: new Set(), drawn: false })
  if (placedRef.current.opening !== opening) placedRef.current = { opening, seqs: new Set(), drawn: false }
  const [, setPlacements] = useState(0)
  // A press moves the list and then its rows report where they are, over a frame or more: the pill keeps the count it had
  // until the press has landed and every stop left has reported since, then shows the new count at once (no 14, 13, 12).
  const settleRef = useRef<Settle>(null)
  const [settling, setSettling] = useState(0)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !landed) return
    const watching = presented && appActive
    const stops = new Set(ahead ? ahead.split(' ').map(Number) : [])
    if (stop !== undefined) stops.add(stop)
    const known = placedRef.current.seqs
    const stopped = [...stops].map(seq => observeRowPlacement(scroller, () => stopRow(scroller, messages, seq), () => stopAbsent(scroller, messages, seq), (where, topCut) => {
      if (seq === stop) setBelow(!topCut)
      if (watching && where === 'seen') setCursor(current => current && takeCallStop(current, seq))
      const since = settleRef.current?.since
      const fresh = !known.has(seq) || (!!since && !since.has(seq))
      known.add(seq)
      since?.add(seq)
      if (fresh) setPlacements(round => round + 1)
    }))
    return () => { for (const unobserve of stopped) unobserve() }
  }, [scrollerRef, messages, stop, ahead, landed, presented, appActive, opening, settling])

  const jump = async () => {
    const viewport = scrollerRef.current
    const started = cursor
    if (!accountId || !chatId || !started || !stops?.length || !viewport || busy) return
    const current = () => cursorRef.current?.opening === started.opening
    settleRef.current = { opening: started.opening, held: shownRef.current, since: null }
    setBusy(true)
    try {
      // One press reaches one stop; a stop whose message is gone (or hidden from me) is passed on the way.
      for (const seq of stops) {
        const message = await stopMessage(messages, accountId, chatId, seq)
        if (!current()) return
        if (message) await requestUnreadMessageReveal({ chatId, locator: { message_id: message.id, message_seq: seq, first_call: null } }, current, viewport)
        setCursor(now => now?.opening === started.opening ? takeCallStop(now, seq) : now)
        if (message) return
      }
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) onError(error)
    } finally {
      if (settleRef.current?.opening === started.opening) settleRef.current.since = new Set()
      setSettling(round => round + 1)
      setBusy(false)
    }
  }
  const placement = placedRef.current
  const placedStops = stops?.filter(seq => placement.seqs.has(seq)).length
  if (stops?.length && placedStops === stops.length) placement.drawn = true
  const placedCount = !stops ? null : placement.drawn || placedStops === stops.length ? placedStops! : null
  const count = settledCount(settleRef, opening, busy, stops, placedCount)
  const shownRef = useRef(count)
  shownRef.current = count
  const mentions: MentionPill | null = presented && count !== 0 ? { count, below, busy, onJump: () => void jump(), onDismiss: dismiss } : null
  return { mentions, dismissUnread: dismiss }
}

function useMountedChat(chatId: string | null | undefined) {
  useEffect(() => {
    keepUnmountedCalls()
    if (!chatId) return
    mountedChats.set(chatId, (mountedChats.get(chatId) ?? 0) + 1)
    return () => {
      const left = mountedChats.get(chatId)! - 1
      if (left) mountedChats.set(chatId, left)
      else mountedChats.delete(chatId)
    }
  }, [chatId])
}

/** A press of `opening` under way: the count it showed, and the stops that have reported since it landed (null: not yet). */
type Settle = { opening: object | null; held: number | null; since: Set<number> | null }

/** The count to show: the one held through a press until it has landed and every stop left has reported since. */
function settledCount(settle: RefObject<Settle | null>, opening: object | null, busy: boolean, stops: readonly number[] | null, placed: number | null): number | null {
  const held = settle.current
  if (held && (held.opening !== opening || (!busy && held.since && stops?.every(seq => held.since!.has(seq))))) settle.current = null
  return settle.current ? settle.current.held : placed
}

/**
 * The server's calls for this opening (@@@opening-calls), asked once the list shows messages past the read position: none
 * past it, none to ask (an empty answer). Undefined until answered.
 */
function useOpeningAnswer(cursor: CallStopCursor | null, messages: readonly MessageItem[]): readonly number[] | undefined {
  const tail = messages.reduce((last, row) => !row.thread_root_id && row.seq > last ? row.seq : last, 0)
  const after = cursor ? cursor.after : null
  const answered = valueOf(useReplica(openingCalls, cursor && after !== null && tail > after ? [cursor.chatId, after, cursor.generation] : null))
  return after !== null && tail <= after ? [] : answered
}

/** The message at a stop, from what is loaded or read from the server; null when it is gone or hidden from me. */
async function stopMessage(messages: readonly MessageItem[], accountId: string, chatId: string, seq: number): Promise<MessageItem | null> {
  const message = messages.find(row => row.chat_id === chatId && row.seq === seq && !row.thread_root_id)
    ?? await readMainMessageAt(accountId, chatId, seq)
  return message && !message.retracted_at && !message.unreadable ? message : null
}

function stopRow(scroller: HTMLElement, messages: readonly MessageItem[], seq: number): HTMLElement | null {
  const message = messages.find(row => row.seq === seq && !row.thread_root_id)
  return message ? messageRowElement(scroller, message.id, seq) ?? null : null
}

/** A stop with no row mounted: before the first mounted row is above, anything else below. */
function stopAbsent(scroller: HTMLElement, messages: readonly MessageItem[], seq: number): RowPlacement {
  const first = scroller.querySelector<HTMLElement>('[data-msg-id]')?.dataset.msgId
  const firstSeq = messages.find(row => row.id === first)?.seq ?? messages.find(row => !row.thread_root_id)?.seq
  return firstSeq !== undefined && seq < firstSeq ? 'above' : 'below'
}
