import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ChatMessagePosition, MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal } from '@/lib/chatUnreadLocator'
import { useConversationMentionAttention, visibleMentionTarget } from '@/lib/messages/mentionJumpSource'
import { isAppActive } from '@/lib/onScreenChat'
import { MentionJump } from './ConversationUnreadJumps'

export type MentionJumpScope = {
  accountId: string | null | undefined
  mobile: boolean
  /** The main line is the one drawn here; whether Gugu is in front only decides what counts as seen. */
  presented: boolean
}
type Input = MentionJumpScope & {
  chatId: string | null | undefined
  scrollerRef: RefObject<HTMLElement | null>
  onError: (error: unknown) => void
}

/**
 * The @ button of one conversation, and the report that settles a mention once its row is on screen, whether reached by
 * the button or by scrolling. Jumping intentionally does not run the first-unread window/commit path: that path may fall
 * forward to a neighbour or write the ordinary read watermark.
 */
export function useMentionJump(input: Input) {
  const { accountId, chatId, presented, scrollerRef, onError } = input
  const attention = useConversationMentionAttention(accountId, chatId, presented)
  const head = attention?.head_seq
  const acknowledge = attention?.acknowledge
  const observe = useCallback((members: readonly MessageItem[], stillVisible: () => boolean) => {
    const inFront = () => isAppActive() && scrollerRef.current?.ownerDocument.visibilityState === 'visible'
    if (!accountId || !chatId || head == null || !inFront() || !stillVisible()) return
    for (const member of members) {
      const target = visibleMentionTarget(member, accountId, chatId, head)
      if (!target) continue
      void acknowledge?.(target, inFront).catch(onError)
      break // One rendered album is one mention.
    }
  }, [accountId, chatId, head, acknowledge, onError, scrollerRef])

  const oldest = attention?.oldest ?? null
  const latest = useRef({ ...input, oldest })
  latest.current = { ...input, oldest }
  const inFlight = useRef<{ accountId: string; chatId: string; target: ChatMessagePosition } | null>(null)
  const [busy, setBusy] = useState<typeof inFlight.current>(null)
  useLayoutEffect(() => () => { inFlight.current = null }, [])
  const jump = useCallback(() => {
    const { accountId, chatId, oldest, scrollerRef, presented } = latest.current
    const viewport = scrollerRef.current
    if (!presented || !accountId || !chatId || !oldest || !viewport) return
    if (inFlight.current?.accountId === accountId && inFlight.current.chatId === chatId) return
    const job = { accountId, chatId, target: oldest }
    inFlight.current = job
    setBusy(job)
    const anchor = oldest.anchor ?? oldest
    const current = () => {
      const read = latest.current
      // Restoring an older window can replace the scroller element. The
      // mounted chat surface still owns the jump and checks the new exact row.
      return inFlight.current === job && read.presented && read.accountId === accountId && read.chatId === chatId
    }
    void requestUnreadMessageReveal({
      chatId, locator: { message_id: anchor.message_id, message_seq: anchor.seq, first_call: null },
      visibleAlbumMember: anchor.message_id !== oldest.message_id ? oldest : undefined,
    }, current, viewport).catch((error: unknown) => {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) latest.current.onError(error)
    }).finally(() => {
      if (inFlight.current !== job) return
      inFlight.current = null
      setBusy(null)
    })
  }, [])

  return {
    onMentionVisible: head == null ? undefined : observe,
    mentionJump: attention && oldest && attention.count > 0
      ? <MentionJump count={attention.count} mobile={input.mobile} onJump={jump} busy={!!busy && busy.accountId === accountId && busy.chatId === chatId} />
      : null,
  }
}
