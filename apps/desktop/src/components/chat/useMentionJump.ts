import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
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
  /** An open of this conversation has answered (a retry's too): what its snapshot holds is read, what comes after lands live. */
  opened: boolean
}
type Input = MentionJumpScope & {
  chatId: string | null | undefined
  /** This opening's entry: the list's first_call as it opened, and the opening's generation. */
  entry: CapturedUnreadEntry | null | undefined
  messages: readonly MessageItem[]
  isAtBottomRef: RefObject<boolean>
  /** At the conversation's real tail, not the bottom of a loaded window with newer still to load. */
  atTail: boolean
  /** The list has landed where this opening puts it: rows passing by before that are not seen. */
  landed: boolean
  scrollerRef: RefObject<HTMLElement | null>
  onError: (error: unknown) => void
}

/**
 * What the 「↑ New messages」 pill shows while calls are left: how many, and whether the next is below the view. `count`
 * null: the server has not answered for this opening's calls, and no pill is drawn (neither a number nor the plain one).
 */
export type MentionPill = { count: number | null; below: boolean; busy: boolean; onJump: () => void; onDismiss: () => void }

/**
 * The calls of one opening of a conversation, stepped through from the 「↑ New messages」 pill (@@@call-stop-cursor): the
 * server's calls from the first one the list named when it opened (@@@opening-calls), and the ones that land while it is
 * open unless they land in view. Until the server answers there is no pill. Each press goes to the next of them in order.
 * Coming back to the bottom after leaving it counts as having seen them all, as does the pill's ×: the stops and the entry
 * both end. Jumping does not run the first-unread window/commit path: that path writes the read watermark.
 */
export function useMentionJump(input: Input) {
  const { accountId, chatId, entry, messages, presented, opened, isAtBottomRef, atTail, landed, scrollerRef, onError } = input
  const [cursor, setCursor] = useState<CallStopCursor | null>(null)
  const [busy, setBusy] = useState(false)
  const [below, setBelow] = useState(false)
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  const presentedRef = useRef(presented)
  presentedRef.current = presented
  // Left the bottom since this opening's stops began (scrolled up, or a press): coming back to the tail reads them as seen.
  const leftBottomRef = useRef(false)

  // Another conversation starts empty; a new opening with something unread starts from its entry. The stops outlive the
  // entry: the pill's first unread consumes it once seen.
  useEffect(() => { setCursor(chatId ? startCallStops(chatId, null) : null) }, [chatId])
  useEffect(() => {
    if (!entry || entry.chatId !== chatId) return
    leftBottomRef.current = false
    setCursor(startCallStops(entry.chatId, entry.locator.first_call?.seq ?? null, entry.generation))
  }, [entry, chatId])
  // A render can come before the effects above catch up with another conversation or a new opening: it neither asks for
  // nor draws anything of the one before.
  const current = !!cursor && cursor.chatId === chatId && (!entry || entry.chatId !== chatId || entry.generation === cursor.generation)
  const answer = valueOf(useReplica(openingCalls, current && cursor.first !== null && opened ? [cursor.chatId, cursor.first, cursor.generation] : null))
  const stops = current ? callStops(cursor, answer) : null
  const stopsRef = useRef(stops)
  stopsRef.current = stops
  useEffect(() => watchLiveCalls((calls) => {
    // A call landing at the bottom I am reading is seen as it lands.
    if (presentedRef.current && isAtBottomRef.current && isAppActive()) return
    setCursor(current => current && withLiveCalls(current, calls))
  }), [isAtBottomRef])

  const dismiss = useCallback(() => {
    setCursor(current => current && startCallStops(current.chatId, null))
    entry?.consume()
  }, [entry])
  const onAtBottomChange = useCallback((atBottom: boolean) => { if (!atBottom) leftBottomRef.current = true }, [])
  useEffect(() => {
    const viewport = scrollerRef.current
    if (!atTail || !leftBottomRef.current || !stopsRef.current?.length || !viewport) return
    // A newer page can reach the server tail before the viewport reports its new bottom.
    const last = [...viewport.firstElementChild?.children ?? []].findLast(row => row.hasAttribute('aria-posinset'))
    const position = last?.getAttribute('aria-posinset')
    if (position && position === last?.getAttribute('aria-setsize')
      && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 80) dismiss()
  }, [atTail, dismiss, scrollerRef])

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
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !landed) return
    const watching = presented && appActive
    const stops = new Set(ahead ? ahead.split(' ').map(Number) : [])
    if (stop !== undefined) stops.add(stop)
    const known = placedRef.current.seqs
    const stopped = [...stops].map(seq => observeRowPlacement(scroller, () => stopRow(scroller, messages, seq), () => stopAbsent(scroller, messages, seq), (where) => {
      if (seq === stop) setBelow(where !== 'above')
      if (watching && where === 'seen') setCursor(current => current && takeCallStop(current, seq))
      if (!known.has(seq)) setPlacements(known.add(seq).size)
    }))
    return () => { for (const unobserve of stopped) unobserve() }
  }, [scrollerRef, messages, stop, ahead, landed, presented, appActive, opening])

  const jump = async () => {
    const viewport = scrollerRef.current
    const started = cursor
    if (!accountId || !chatId || !started || !stops?.length || !viewport || busy) return
    const current = () => cursorRef.current?.opening === started.opening
    leftBottomRef.current = true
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
      setBusy(false)
    }
  }
  const placement = placedRef.current
  const placedStops = stops?.filter(seq => placement.seqs.has(seq)).length
  if (stops?.length && placedStops === stops.length) placement.drawn = true
  const count = !stops ? null : placement.drawn || placedStops === stops.length ? placedStops! : null
  const mentions: MentionPill | null = presented && count !== 0 ? { count, below, busy, onJump: () => void jump(), onDismiss: dismiss } : null
  return { mentions, dismissUnread: dismiss, onAtBottomChange }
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
