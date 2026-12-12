import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import {
  currentCallStop, needsServerCalls, passCallStop, remainingCallStops, startCallStops, withLiveCalls, withServerCalls, type CallStopCursor,
} from '@/lib/messages/callStopCursor'
import { watchLiveCalls } from '@/lib/messages/liveCalls'
import { NEXT_CALLS_BATCH, readNextCalls } from '@/lib/messages/nextCalls'
import { isAppActive } from '@/lib/onScreenChat'
import { useChatStoreSelect } from '@/store/chatContext'
import { readMainMessageAt } from '@/store/chatWindowPublication'
import { messageRowElement } from './messageAlbum'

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
  const { accountId, chatId, entry, messages, presented, isAtBottomRef, atTail, scrollerRef, onError } = input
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
    setCursor(startCallStops(entry.chatId, entry.locator.first_call?.seq ?? null, entry.calls))
  }, [entry, chatId])
  // A call covered by the open response isn't announced again. Only a refresh anchored at the same first
  // call describes this opening: don't reset its position, or let a subsequent read erase its stops.
  const listed = useChatStoreSelect(({ activeChat }) => activeChat && activeChat.id === cursor?.chatId
    && activeChat.first_call && activeChat.first_call.seq === cursor.seqs[0] ? activeChat.calls : 0)
  useEffect(() => {
    if (listed) setCursor(now => retainOpeningCount(now, listed))
  }, [listed, cursor?.opening])
  useEffect(() => watchLiveCalls((calls, opening) => {
    if (opening) {
      if (presentedRef.current && opening.accountId === accountId) setCursor(current =>
        current?.chatId === opening.chatId && current.seqs[0] === opening.firstSeq
          ? retainOpeningCount(current, opening.count) : current)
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

  // Which way the next stop is from what is on screen, kept as the reader scrolls.
  const stop = currentCallStop(cursor, messages, accountId)
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || stop === undefined) return
    const place = () => setBelow(stopIsBelow(scroller, messages, stop))
    place()
    scroller.addEventListener('scroll', place, { passive: true })
    return () => scroller.removeEventListener('scroll', place)
  }, [scrollerRef, messages, stop])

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

function retainOpeningCount(cursor: CallStopCursor | null, count: number): CallStopCursor | null {
  return cursor?.more && count > cursor.calls ? { ...cursor, calls: count } : cursor
}

/** The message at a stop, from what is loaded or read from the server; null when it is gone or hidden from me. */
async function stopMessage(messages: readonly MessageItem[], accountId: string, chatId: string, seq: number): Promise<MessageItem | null> {
  const message = messages.find(row => row.chat_id === chatId && row.seq === seq && !row.thread_root_id)
    ?? await readMainMessageAt(accountId, chatId, seq)
  return message && !message.retracted_at && !message.unreadable ? message : null
}

/** The stop at `seq` is not above the viewport: its row is on screen or under it, or it follows the mounted range. */
function stopIsBelow(scroller: HTMLElement, messages: readonly MessageItem[], seq: number): boolean {
  const message = messages.find(row => row.seq === seq && !row.thread_root_id)
  const row = message && messageRowElement(scroller, message.id, seq)
  if (row) return row.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top
  // The virtual list can start well after the loaded window. Compare seqs, not a row index (albums share a row).
  const firstId = scroller.querySelector<HTMLElement>('[data-msg-id]')?.dataset.msgId
  const first = messages.find(row => firstId ? row.id === firstId : !row.thread_root_id)
  return first !== undefined && seq > first.seq
}
