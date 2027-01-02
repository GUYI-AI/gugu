import { useLayoutEffect, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { unknownMemberName } from '@/lib/memberFallbackName'
import { useChatStoreSelect } from '@/store/chatContext'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import type { MessageMenuTarget } from './messageMenuTarget'
import type { QuoteSelection } from './messageQuoteContent'
import { quoteAnchor, watchQuoteMarks } from './quoteMarks'

type SelectionTarget = Extract<MessageMenuTarget, { kind: 'selection' }>

export function useBubbleSelection({ bubbleRef, msg, compactMobile, avatarName, onQuote }: {
  bubbleRef: RefObject<HTMLDivElement | null>
  msg: MessageItem
  compactMobile: boolean
  avatarName: string
  onQuote: (message: MessageItem, selection: QuoteSelection) => void
}) {
  const passages = useChatStoreSelect(state => {
    const items = state.draftQuotes[msg.chat_id]?.passages
    return items?.some(item => item.anchor.itemId === msg.id) ? items : undefined
  })
  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    const row = bubble?.closest<HTMLElement>('[data-message-bubble-column]')
    if (!passages || !row || !bubble || compactMobile || msg.retracted_at || msg.unreadable) return
    return watchQuoteMarks(bubble, bubble, row, passages, msg.id)
  }, [passages, bubbleRef, compactMobile, msg.id, msg.retracted_at, msg.unreadable])

  function comment(text: string, at?: Range) {
    const bubble = bubbleRef.current!
    // The desktop has a range. A phone picks words in a separate sheet, anchored to the original bubble.
    openCommentLine({ kind: 'chat', chatId: msg.chat_id }, at ?? bubble, bubble.closest<HTMLElement>('[data-unread-stream-surface]') ?? bubble, {
      kind: 'message', messageId: msg.id, authorId: msg.sender_user_id ?? null, authorName: avatarName.trim() || unknownMemberName(), text,
      source: { kind: 'chat', chatId: msg.chat_id, messageId: msg.id },
      ...(msg.is_whisper ? { audience: { is_whisper: true, sender_user_id: msg.sender_user_id, to_user_ids: msg.to_user_ids } } : {}),
    })
  }

  function actions({ text, at }: SelectionTarget, close: () => void) {
    if (!text) return {}
    return {
      onQuoteSelection: () => {
        const bubble = bubbleRef.current!
        const anchor = at && quoteAnchor(bubble, msg.id, at)
        onQuote({ ...msg, content: text }, { originalContent: msg.content, ...(anchor ? { anchor } : {}) })
        bubble.ownerDocument.getSelection()?.removeAllRanges()
        close()
      },
      ...(at ? { onCommentSelection: () => { comment(text, at); close() } } : {}),
    }
  }

  return { actions, comment }
}
