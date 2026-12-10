import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ChatMessagePosition } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal } from '@/lib/chatUnreadLocator'
import type { MentionJumpTarget } from '@/lib/messages/mentionJumpSource'

type Input = {
  accountId: string | null | undefined
  chatId: string | null | undefined
  visible: boolean
  oldest: MentionJumpTarget | null
  scrollerRef: RefObject<HTMLElement | null>
  onHandled: (target: ChatMessagePosition) => void | Promise<void>
  onError: (error: unknown) => void
}

/**
 * Only the exact mounted row can complete an @ action. This intentionally does
 * not run the first-unread window/commit path: that path may fall forward to a
 * neighbour or write the ordinary read watermark.
 */
export function useMentionJump(input: Input) {
  const latest = useRef(input)
  latest.current = input
  const inFlight = useRef<{ accountId: string; chatId: string; target: ChatMessagePosition } | null>(null)
  const [busy, setBusy] = useState<typeof inFlight.current>(null)
  useLayoutEffect(() => () => { inFlight.current = null }, [])
  const jump = useCallback(() => {
    const { accountId, chatId, oldest, scrollerRef, visible } = latest.current
    const viewport = scrollerRef.current
    if (!visible || !accountId || !chatId || !oldest || !viewport) return
    if (inFlight.current?.accountId === accountId && inFlight.current.chatId === chatId) return
    const job = { accountId, chatId, target: oldest }
    inFlight.current = job
    setBusy(job)
    const anchor = oldest.anchor ?? oldest
    const current = () => {
      const read = latest.current
      const next = read.oldest
      return inFlight.current === job && read.visible && read.accountId === accountId && read.chatId === chatId
        && next?.message_id === oldest.message_id && next.seq === oldest.seq
        && (next.anchor ?? next).message_id === anchor.message_id && (next.anchor ?? next).seq === anchor.seq
    }
    void requestUnreadMessageReveal({
      chatId, locator: { message_id: anchor.message_id, message_seq: anchor.seq, first_call: null },
      visibleAlbumMember: anchor.message_id !== oldest.message_id ? oldest : undefined,
    }, current, viewport).then(async () => {
      if (current()) await latest.current.onHandled(oldest)
    }).catch((error: unknown) => {
      if (current() && !(error instanceof DOMException && error.name === 'AbortError')) latest.current.onError(error)
    }).finally(() => {
      if (inFlight.current !== job) return
      inFlight.current = null
      setBusy(null)
    })
  }, [])
  return { jump, busy: !!busy && busy.accountId === input.accountId && busy.chatId === input.chatId }
}
