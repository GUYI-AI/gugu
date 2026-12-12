import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import {
  callStopsAhead, callsThrough, countNeedsServer, currentCallStop, needsServerCalls, passCallStop, remainingCallStops, retainOpeningCount, seeCallStop, startCallStops, withLiveCalls, withServerCalls,
  type CallStopCursor,
} from '@/lib/messages/callStopCursor'
import { watchLiveCalls } from '@/lib/messages/liveCalls'
import { NEXT_CALLS_BATCH, readNextCalls } from '@/lib/messages/nextCalls'
import { isAppActive, useAppActive } from '@/lib/onScreenChat'
import { useChatStoreSelect } from '@/store/chatContext'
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
  /** This opening's entry: the list's first_call and calls as they were when it opened. */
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

/** What the 「↑ New messages」 pill shows while calls are left: how many, and whether the next is below the view. */
export type MentionPill = { count: number; below: boolean; busy: boolean; onJump: () => void; onDismiss: () => void }

/**
 * The calls of one opening of a conversation, stepped through from the 「↑ New messages」 pill (@@@call-stop-cursor). It
 * starts from the first call the list named when the conversation opened, asks the server for the ones after it a batch
 * at a time as presses use them up, adds the ones that land while it is open unless they land in view, and each press
 * goes to the next of them in order. Coming back to the bottom after leaving it counts as having seen them all, as does
 * the pill's ×: the stops and the entry both end. Jumping does not run the first-unread window/commit path: that path
 * writes the read watermark.
 */
export function useMentionJump(input: Input) {
  const { accountId, chatId, entry, messages, presented, isAtBottomRef, atTail, landed, scrollerRef, onError } = input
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
    setCursor(startCallStops(entry.chatId, entry.locator.first_call?.seq ?? null, entry.calls, entry.through))
  }, [entry, chatId])
  // A call covered by the open response isn't announced again. Only a refresh anchored at the same first
  // call describes this opening: don't reset its position, or let a subsequent read erase its stops. The opening is
  // known by its first call as it opened (`first`): a stop seen or passed since leaves `seqs`, not the opening.
  const listedRow = (activeChat: ChatItem | null | undefined) => activeChat && activeChat.id === cursor?.chatId
    && activeChat.first_call && activeChat.first_call.seq === cursor.first ? activeChat : null
  const listed = useChatStoreSelect(({ activeChat }) => listedRow(activeChat)?.calls ?? 0)
  const listedThrough = useChatStoreSelect(({ activeChat }) => { const row = listedRow(activeChat); return row ? callsThrough(row) : 0 })
  useEffect(() => {
    if (listed) setCursor(now => now && retainOpeningCount(now, listed, listedThrough))
  }, [listed, listedThrough, cursor?.opening])
  useEffect(() => watchLiveCalls((calls, opening) => {
    if (opening) {
      if (presentedRef.current && opening.accountId === accountId) setCursor(current =>
        current?.chatId === opening.chatId && current.first === opening.firstSeq
          ? retainOpeningCount(current, opening.count, opening.through) : current)
      return
    }
    // A call landing at the bottom I am reading is seen as it lands.
    if (presentedRef.current && isAtBottomRef.current && isAppActive()) return
    setCursor(current => current && withLiveCalls(current, calls))
  }), [accountId, isAtBottomRef])

  const dismiss = useCallback(() => {
    setCursor(current => current && startCallStops(current.chatId, null))
    entry?.consume()
  }, [entry])
  const onAtBottomChange = useCallback((atBottom: boolean) => { if (!atBottom) leftBottomRef.current = true }, [])
  useEffect(() => {
    const viewport = scrollerRef.current
    if (!atTail || !leftBottomRef.current || !remainingCallStops(cursorRef.current) || !viewport) return
    // A newer page can reach the server tail before the viewport reports its new bottom.
    const last = [...viewport.firstElementChild?.children ?? []].findLast(row => row.hasAttribute('aria-posinset'))
    const position = last?.getAttribute('aria-posinset')
    if (position && position === last?.getAttribute('aria-setsize')
      && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 80) dismiss()
  }, [atTail, dismiss, scrollerRef])

  // Each stop ahead whose row is seen on screen stops being one, as a read is taken: on screen while the app is in front,
  // however it got there (the opening landing on it, a scroll, rows around it changing). The next stop's placement also
  // says which way the pill points.
  const appActive = useAppActive()
  const stop = currentCallStop(cursor, messages, accountId)
  const ahead = callStopsAhead(cursor, messages, accountId).join(' ')
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !landed) return
    const watching = presented && appActive
    const stops = new Set(ahead ? ahead.split(' ').map(Number) : [])
    if (stop !== undefined) stops.add(stop)
    const stopped = [...stops].map(seq => observeRowPlacement(scroller, () => stopRow(scroller, messages, seq), () => stopAbsent(scroller, messages, seq), (where) => {
      if (seq === stop) setBelow(where !== 'above')
      if (watching && where === 'seen') setCursor(current => current && seeCallStop(current, seq))
    }))
    return () => { for (const unobserve of stopped) unobserve() }
  }, [scrollerRef, messages, stop, ahead, landed, presented, appActive])

  // The list's count is a hint once it leans on a call past the opening's snapshot: the server's batch settles which calls
  // remain, so a miscounted later call never removes an older stop.
  const unsure = !!cursor && !!chatId && presented && !busy && countNeedsServer(cursor)
  useEffect(() => {
    if (!unsure || !cursor || !chatId) return
    const { opening, asked } = cursor
    let live = true
    readNextCalls(chatId, asked).then(seqs => {
      if (live) setCursor(now => now?.opening === opening && now.asked === asked ? withServerCalls(now, seqs, NEXT_CALLS_BATCH) : now)
    }, (error: unknown) => { if (live && !(error instanceof DOMException && error.name === 'AbortError')) onError(error) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one ask per opening and position; the cursor's other changes do not re-ask
  }, [unsure, cursor?.opening, cursor?.asked, chatId])

  const jump = async () => {
    const viewport = scrollerRef.current
    const started = cursor
    if (!accountId || !chatId || !started || remainingCallStops(started) === 0 || !viewport || busy) return
    const current = () => cursorRef.current?.opening === started.opening
    let here = started
    const update = (step: (cursor: CallStopCursor) => CallStopCursor) => {
      here = step(here)
      setCursor(now => now?.opening === started.opening ? step(now) : now)
    }
    leftBottomRef.current = true
    setBusy(true)
    try {
      // One press reaches one stop; a stop whose message is gone (or hidden from me) is passed on the way. The server is
      // asked only when what is known runs out (or a call landed past what it answered).
      for (;;) {
        if (needsServerCalls(here)) {
          const seqs = await readNextCalls(chatId, here.asked)
          if (!current()) return
          update(cursor => withServerCalls(cursor, seqs, NEXT_CALLS_BATCH))
        }
        const seq = currentCallStop(here, messages, accountId)
        if (seq === undefined) return
        const message = await stopMessage(messages, accountId, chatId, seq)
        if (!current()) return
        if (message) await requestUnreadMessageReveal({ chatId, locator: { message_id: message.id, message_seq: seq, first_call: null } }, current, viewport)
        update(cursor => passCallStop(cursor, seq))
        if (message) return
      }
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) onError(error)
    } finally {
      setBusy(false)
    }
  }
  const count = remainingCallStops(cursor)
  const mentions: MentionPill | null = presented && count > 0 ? { count, below, busy, onJump: () => void jump(), onDismiss: dismiss } : null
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
