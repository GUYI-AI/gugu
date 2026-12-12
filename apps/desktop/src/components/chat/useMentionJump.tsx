import { useCallback, useSyncExternalStore, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal } from '@/lib/chatUnreadLocator'
import { mentionsFor, watchMentions } from '@/lib/messages/mentionWindow'
import { writeRead } from '@/lib/readWriter'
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
  const line = accountId && chatId && presented ? mentionsFor(accountId, chatId) : undefined
  const page = useSyncExternalStore(watchMentions, () => accountId && chatId && presented
    ? mentionsFor(accountId, chatId)?.snapshot() : undefined)
  const [busy, setBusy] = useState(false)
  const observe = useCallback((members: readonly MessageItem[], stillVisible: () => boolean) => {
    if (!accountId || !chatId || !page || !line || !isAppActive()) return
    const hit = page.items.find(i => members.some(m => m.chat_id === chatId && !m.retracted_at && !m.unreadable && m.id === i.id && m.seq === i.seq))
    if (!hit || line.snapshot() !== page || !stillVisible()) return
    const mentions = { seat: page.seat, more: page.more, items: [hit] }
    void writeRead({ kind: 'main', chatId, seq: null, mentions, viewer: accountId })
      .then(() => line.seen(mentions), onError)
  }, [accountId, chatId, page, line, onError])

  const oldest = page?.items[0]
  const jump = () => {
    const viewport = scrollerRef.current
    if (!chatId || !accountId || !oldest || !viewport || busy) return
    const current = () => mentionsFor(accountId, chatId) === line && line?.snapshot()?.seat === page.seat
    setBusy(true)
    void requestUnreadMessageReveal({
      chatId, locator: { message_id: oldest.id, message_seq: oldest.seq, first_call: null },
    }, current, viewport).catch((error: unknown) => {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) onError(error)
    }).finally(() => setBusy(false))
  }
  return {
    onMentionVisible: oldest ? observe : undefined,
    mentionJump: oldest ? <MentionJump count={page.more ? 100 : page.items.length} mobile={input.mobile} onJump={jump} busy={busy} /> : null,
  }
}
