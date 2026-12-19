import { useCallback, useLayoutEffect, useRef, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { composerCardCopy } from '../lib/composerCardCopy'
import { quoteLineText } from '../components/chat/quoteLineText'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import type { ChatMessageComposerProps } from '../components/chat/chatComposerModels'
import type { QuoteSelection } from '../components/chat/messageQuoteContent'
import { useChatStore } from '../store/chatContext'

type Quote = NonNullable<ChatMessageComposerProps['quoteContent']>

/** Every conversation surface preserves the same selection intent, source and cancellation token. */
export function useMessageQuote(chatId: string | null, senderNameOf: (id: string | null) => string) {
  const { t } = useTranslation('messaging')
  const { draftQuotes, setDraftQuote } = useChatStore('draftQuotes', 'setDraftQuote')
  const quote = chatId ? draftQuotes[chatId] ?? null : null
  const previous = useRef({ chatId, quote })
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = { chatId, quote }
    if (old.chatId && old.chatId !== chatId) setDraftQuote(old.chatId, current => current === old.quote ? null : current)
  }, [chatId, quote, setDraftQuote])
  const latest = useRef({ senderNameOf, t })
  latest.current = { senderNameOf, t }
  const setQuote = useCallback((next: SetStateAction<Quote | null | undefined>) => {
    if (chatId) setDraftQuote(chatId, next)
  }, [chatId, setDraftQuote])
  const onQuote = useCallback((msg: MessageItem, selection?: QuoteSelection) => {
    setQuote(() => {
      // Words picked are the excerpt, whatever else the message holds (a picture's caption too), and travel with the reply.
      // A whole message travels as the reply's link alone and shows as every quote of it does (@@@quote-line-text): an
      // attachment by its kind (the line draws an image's thumbnail), a card by its head in the sender's place.
      const attachment = !selection && msg.content_type === 'attachment' && !parseVoiceAttachmentContent(msg.content) ? parseAttachmentContent(msg.content, msg) ?? undefined : undefined
      const { t: tr, senderNameOf: nameOf } = latest.current
      const line = selection ? null : quoteLineText(tr, { id: msg.id, content: msg.content, gone: !!msg.retracted_at })
      return {
        messageId: msg.id, source: msg, attachment,
        senderName: line?.card ? tr(composerCardCopy[line.card].head) : nameOf(msg.sender_user_id),
        // Only an explicit selection is an excerpt. Attachment/card labels are presentation, not excerpts.
        originalContent: selection?.originalContent,
        content: line ? line.text : msg.content ?? '',
      }
    })
  }, [setQuote])
  return { quote, setQuote, onQuote }
}
