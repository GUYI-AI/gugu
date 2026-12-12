import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal, type CapturedUnreadEntry } from '@/lib/chatUnreadLocator'
import { currentCallStop, passCallStop, remainingCallStops, startCallStops, withLiveCalls, type CallStopCursor } from '@/lib/messages/callStopCursor'
import { watchLiveCalls } from '@/lib/messages/liveCalls'
import { isAppActive } from '@/lib/onScreenChat'
import { readMainMessageAt } from '@/store/chatWindowPublication'
import { MentionJump } from './ConversationUnreadJumps'

export type MentionJumpScope = {
  accountId: string | null | undefined
  mobile: boolean
  /** The main line is the one drawn here. */
  presented: boolean
}
type Input = MentionJumpScope & {
  chatId: string | null | undefined
  /** This opening's entry: its callSeqs are the list's first_call.seqs as they were when it opened. */
  entry: CapturedUnreadEntry | null | undefined
  messages: readonly MessageItem[]
  isAtBottomRef: RefObject<boolean>
  scrollerRef: RefObject<HTMLElement | null>
  onError: (error: unknown) => void
}

/**
 * The @ button of one opening of a conversation (@@@call-stop-cursor). It starts from the calls the list named when the
 * conversation opened, adds the ones that land while it is open unless they land in view, and each press goes to the
 * next of them in order. Jumping does not run the first-unread window/commit path: that path writes the read watermark.
 */
export function useMentionJump(input: Input) {
  const { accountId, chatId, entry, messages, presented, isAtBottomRef, scrollerRef, onError } = input
  const [cursor, setCursor] = useState<CallStopCursor | null>(null)
  const [busy, setBusy] = useState(false)
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  const presentedRef = useRef(presented)
  presentedRef.current = presented

  // Another conversation starts empty; a new opening with something unread starts from its entry. The stops outlive the
  // entry: the 「↑ New messages」 pill consumes it once seen.
  useEffect(() => { setCursor(chatId ? startCallStops(chatId, []) : null) }, [chatId])
  useEffect(() => { if (entry && entry.chatId === chatId) setCursor(startCallStops(entry.chatId, entry.callSeqs)) }, [entry, chatId])
  useEffect(() => watchLiveCalls((calls) => {
    // A call landing at the bottom I am reading is seen as it lands.
    if (presentedRef.current && isAtBottomRef.current && isAppActive()) return
    setCursor(current => current && withLiveCalls(current, calls))
  }), [isAtBottomRef])

  const stop = currentCallStop(cursor)
  const jump = async () => {
    const viewport = scrollerRef.current
    const started = cursor
    if (!accountId || !chatId || !started || stop === undefined || !viewport || busy) return
    const current = () => cursorRef.current?.opening === started.opening
    const pass = (seq: number) => setCursor(now => now?.opening === started.opening ? passCallStop(now, seq) : now)
    setBusy(true)
    try {
      // One press reaches one stop; a stop whose message is gone (or hidden from me) is passed on the way.
      for (let at = started.next; at < started.seqs.length; at++) {
        const seq = started.seqs[at]!
        const message = messages.find(row => row.chat_id === chatId && row.seq === seq && !row.thread_root_id)
          ?? await readMainMessageAt(accountId, chatId, seq)
        if (!current()) return
        if (!message || message.retracted_at || message.unreadable) { pass(seq); continue }
        await requestUnreadMessageReveal({ chatId, locator: { message_id: message.id, message_seq: seq, first_call: null } }, current, viewport)
        pass(seq)
        return
      }
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) onError(error)
    } finally {
      setBusy(false)
    }
  }
  const count = remainingCallStops(cursor)
  return {
    mentionJump: presented && count > 0 ? <MentionJump count={count} mobile={input.mobile} onJump={() => void jump()} busy={busy} /> : null,
  }
}
