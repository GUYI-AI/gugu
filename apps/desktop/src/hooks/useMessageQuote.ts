import { useCallback, useMemo, useRef, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { resolveReplyDelivery } from '@gugu/core/shared/replyDelivery'
import { isOwnedAgent } from '../lib/agents/ownedAgentConversation'
import { useAuth } from '../store/auth'
import { composerCardCopy } from '../lib/composerCardCopy'
import { quoteLineText } from '../components/chat/quoteLineText'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import type { ChatMessageComposerProps } from '../components/chat/chatComposerModels'
import type { QuoteSelection } from '../components/chat/messageQuoteContent'
import { useChatStore } from '../store/chatContext'

type Quote = NonNullable<ChatMessageComposerProps['quoteContent']>

/** Every conversation surface preserves the same selection intent, source and cancellation token. */
export function useMessageQuote(chatId: string | null, senderNameOf: (id: string | null) => string, messages: readonly MessageItem[]) {
  const { t } = useTranslation('messaging')
  const { draftQuotes, setDraftQuote, identitiesById } = useChatStore('draftQuotes', 'setDraftQuote', 'identitiesById')
  const userId = useAuth().user?.id ?? null
  const held = chatId ? draftQuotes[chatId] ?? null : null
  const latest = useRef({ senderNameOf, t, userId, identitiesById })
  latest.current = { senderNameOf, t, userId, identitiesById }
  const setQuote = useCallback((next: SetStateAction<Quote | null | undefined>) => {
    // A quoted whisper is answered privately: its other side goes into the draft with it.
    if (chatId) setDraftQuote(chatId, next, ({ source }) => {
      const { userId: me, identitiesById: identities } = latest.current
      return resolveReplyDelivery({ senderUserId: me, source, ownsAgent: (id) => isOwnedAgent(identities[id], me) })?.toUserIds[0]
    })
  }, [chatId, setDraftQuote])
  const quoteOf = useCallback((msg: MessageItem, selection?: QuoteSelection): Quote => {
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
  }, [])
  const onQuote = useCallback((msg: MessageItem, selection?: QuoteSelection) => setQuote(() => quoteOf(msg, selection)), [setQuote, quoteOf])
  // A quote restored from disk holds no words (chatDraftStorage): they are the message's own as it reads now.
  const original = held?.stored ? messages.find((message) => message.id === held.messageId) : undefined
  const senderName = held?.stored ? senderNameOf(held.source?.sender_user_id ?? null) : ''
  const quote = useMemo(() => {
    if (!held?.stored) return held
    return original ? { ...quoteOf(original), stored: true as const } : { ...held, senderName, unloaded: true as const }
  }, [held, original, senderName, quoteOf])
  return { quote, setQuote, onQuote }
}
