import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { readAuthorizedMessageById } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'
import { readDisplayIdentities } from '@/lib/identityReadAdapter'
import { subscribeMessageGone } from '@/lib/messageGone'
import { subscribeRosterChanges } from '@/lib/rosterChanges'
import { subscribeRoomChanges } from '@/lib/roomChanges'
import { link } from '@/lib/connection/link'
import { replica, useReplica } from '@/lib/replica'
import { useSelect } from '@/lib/selectStore'
import { useChatsWhile } from '@/store/chatContext'

type Origin = { message: MessageItem; author: string | null }
type OriginKey = [topicId: string, sourceChatId: string, sourceMessageId: string, accountId: string]

const canShowOrigin = {
  get: () => link.state() !== 'down' && document.visibilityState !== 'hidden',
  subscribe(listener: () => void) {
    const stop = link.onChange(listener)
    document.addEventListener('visibilitychange', listener)
    return () => { stop(); document.removeEventListener('visibilitychange', listener) }
  },
}

/** One authorized source reference per topic/account. No snapshot/local cache, receipt, notification or ingestion. */
const topicOrigin = replica<OriginKey, Origin | null>({
  name: 'phoneTopicOrigin',
  scope: 'account',
  fresh: Infinity,
  keep: 0,
  networkRead: async ({ signal }, owner, _topicId, sourceChatId, sourceMessageId, accountId) => {
    if (owner !== accountId || !canShowOrigin.get()) return null
    const message = await readAuthorizedMessageById(sourceMessageId, owner, signal)
    if (!message || message.id !== sourceMessageId || message.chat_id !== sourceChatId
      || message.retracted_at || message.is_whisper || message.unreadable) return null
    const [visible] = await visibleMessageRows(owner, [message])
    signal.throwIfAborted()
    if (!visible) return null
    const author = message.sender_user_id
      ? (await readDisplayIdentities([message.sender_user_id], signal))[0]?.display_name
      : message.via_webhook_name
    signal.throwIfAborted()
    return canShowOrigin.get() ? { message, author: author ?? null } : null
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
      const stopVisibility = canShowOrigin.subscribe(reset)
      return () => { stopGone(); stopRoster(); stopSettings(); stopVisibility() }
    },
  },
})

export function useTopicOrigin(topicId: string | undefined, sourceChatId: string | null | undefined,
  sourceMessageId: string | null | undefined, accountId: string | null): Origin | null {
  const visible = useSelect(canShowOrigin, value => value)
  const args: OriginKey | null = visible && topicId && sourceChatId && sourceMessageId && accountId
    ? [topicId, sourceChatId, sourceMessageId, accountId] : null
  const reading = useReplica(topicOrigin, args)
  if (reading.state !== 'value' || reading.stale || reading.error) return null
  return reading.value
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
