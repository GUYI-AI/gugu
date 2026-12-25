import { useMemo } from 'react'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { useContactAliases } from '../../hooks/useContactAliases'
import { readAuthorizedMessageById } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'
import { readDisplayIdentities } from '@/lib/identityReadAdapter'
import { subscribeMessageGone } from '@/lib/messageGone'
import { subscribeRosterChanges } from '@/lib/rosterChanges'
import { subscribeRoomChanges } from '@/lib/roomChanges'
import { replica, useReplica, valueOf } from '@/lib/replica'
import { useChatsWhile } from '@/store/chatContext'
import { hiddenSenders } from '@/lib/hiddenSenders'

type Origin = { message: MessageItem; author: string | null }
type OriginKey = [topicId: string, sourceChatId: string, sourceMessageId: string, accountId: string]

/**
 * One authorized source reference per topic/account. No snapshot/local cache, receipt, notification or ingestion.
 * A card once read stays until the message is retracted or deleted or the reader's access changes: a hidden page or a
 * dropped link only delays a read that has not landed yet. Withdrawing it took the card out of the layout and put it
 * back, which moved the reader of a short topic onto the bottom (A15).
 */
const topicOrigin = replica<OriginKey, Origin | null>({
  name: 'phoneTopicOrigin',
  scope: 'account',
  fresh: Infinity,
  keep: 0,
  networkRead: async ({ signal }, owner, _topicId, sourceChatId, sourceMessageId, accountId) => {
    if (owner !== accountId) return null
    const message = await readAuthorizedMessageById(sourceMessageId, owner, signal)
    if (!message || message.id !== sourceMessageId || message.chat_id !== sourceChatId
      || message.retracted_at || message.is_whisper || message.unreadable
      || (message.sender_user_id && hiddenSenders().has(message.sender_user_id))) return null
    const [visible] = await visibleMessageRows(owner, [message])
    signal.throwIfAborted()
    if (!visible) return null
    const author = message.sender_user_id
      ? (await readDisplayIdentities([message.sender_user_id], signal))[0]?.display_name
      : message.via_webhook_name
    signal.throwIfAborted()
    return { message, author: author ?? null }
  },
  watch: {
    group: (...args) => JSON.stringify(args),
    start(owner, topicId, sourceChatId, sourceMessageId, accountId) {
      const reset = () => { void topicOrigin.reset(topicId, sourceChatId, sourceMessageId, accountId) }
      const contains = (id: string) => id === sourceChatId || id === topicId
      const stopGone = subscribeMessageGone((id, _seq, local) => {
        if (id === sourceChatId && (!local || (local.accountId === owner && local.messageId === sourceMessageId))) reset()
      })
      const stopRoster = subscribeRosterChanges((viewer, changes) => {
        if (viewer === owner && changes.some(change => contains(change.chatId))) reset()
      })
      const stopSettings = subscribeRoomChanges((viewer, id, kind) => {
        if (viewer === owner && contains(id) && kind === 'settings') reset()
      })
      return () => { stopGone(); stopRoster(); stopSettings() }
    },
  },
})

export function useTopicOrigin(topicId: string | undefined, sourceChatId: string | null | undefined,
  sourceMessageId: string | null | undefined, accountId: string | null): Origin | null {
  const args: OriginKey | null = topicId && sourceChatId && sourceMessageId && accountId
    ? [topicId, sourceChatId, sourceMessageId, accountId] : null
  const aliases = useContactAliases()
  const origin = valueOf(useReplica(topicOrigin, args)) ?? null
  const alias = origin ? aliases[origin.message.sender_user_id ?? ''] : null
  return useMemo(() => origin && alias ? { ...origin, author: alias } : origin, [origin, alias])
}

type TopicSource = { chat_id: string; source_message_id?: string | null }

export function useChatAreaTopicOrigin(chat: ChatItem | null | undefined, topics: readonly TopicSource[],
  enabled: boolean, accountId: string | null) {
  const sourceChat = useChatsWhile(chat?.kind === 'topic').find(item => item.id === chat?.source_chat_id)
  const sourceMessageId = chat?.source_message_id
    ?? topics.find(topic => topic.chat_id === chat?.id)?.source_message_id
  const origin = useTopicOrigin(enabled && sourceChat && chat?.kind === 'topic' ? chat.id : undefined,
    chat?.source_chat_id, sourceMessageId, accountId)
  return { sourceChat, topicOrigin: origin }
}
