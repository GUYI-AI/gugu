import { useSupportDm } from '@/features/support/supportContext'
import { supportRows } from '@/features/support/customerSupport'
import { useEffect, useMemo } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { visibleDeliveryMessages } from '@gugu/core/shared/ui/systemNotice'
import { removePendingAgentCard, type PendingAgentCard } from '../../lib/messages/pendingAgentCardBridge'
import type { ChatListRowItem } from './MessageList'

/** A pending new-agent card as the row the host will write (@@@pending-agent-card): same id, after every row (seq -1). */
function pendingCardRow(card: PendingAgentCard, userId: string): MessageItem {
  return {
    id: card.id, chat_id: card.chatId, sender_user_id: userId, to_user_ids: [], is_whisper: false, seq: -1,
    content: card.text, content_type: 'card', reply_to_message_id: null, thread_root_id: null, is_thread_root: false,
    retracted_at: null, created_at: card.createdAt, reactions: [], is_mine: true, delivered: false, delivery_status: null,
    // Not a send of this renderer (the host writes it): no send state, so it is drawn as the host's row will be, ❌ a
    // sending line under it that the host's row would take away.
    local_agent_card: card.agentType ?? true,
  }
}

/** A conversation's list rows: its visible messages, and its pending cards after them. */
export function useChatRows(messages: readonly MessageItem[], pendingCards: readonly PendingAgentCard[] = [], userId?: string | null, chat?: ChatItem | null): { rows: ChatListRowItem[]; listedMessages: MessageItem[] } {
  const support = useSupportDm(chat)
  const landed = useMemo(() => pendingCards.filter((card) => messages.some((m) => m.id === card.id)), [messages, pendingCards])
  // The host's row is here: it is the card now.
  useEffect(() => { for (const card of landed) removePendingAgentCard(card.id) }, [landed])
  return useMemo(() => {
    const pending = userId ? pendingCards.filter((card) => !landed.includes(card)).map((card) => pendingCardRow(card, userId)) : []
    const listedMessages = visibleDeliveryMessages(pending.length ? [...messages, ...pending] : messages)
    if (support) {
      const rows = supportRows(listedMessages, support)
      return { rows, listedMessages: rows.map(row => row.message) }
    }
    return { rows: listedMessages.map((message) => ({ type: 'message' as const, message })), listedMessages }
  }, [messages, pendingCards, landed, userId, support])
}
