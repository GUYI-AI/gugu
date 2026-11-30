import { useCallback } from 'react'
import type { NotificationLevel } from '@gugu/core/shared/types/chat'
import type { GroupNotificationRules } from './groupNotificationRuleModel'
import { chatDb } from '@/lib/supabase'
import { replica, useReplica } from '@/lib/replica'
import { useChatStore } from '@/store/chatContext'
import { useRoomAuthorityRevision } from '@/hooks/useRoomAuthorityRevision'

export type { GroupNotificationRules } from './groupNotificationRuleModel'

/** Existing member-scoped SELECTs only. A visible topic is not necessarily a joined topic: absent rows stay unknown. */
export async function readGroupNotificationRules(chatId: string): Promise<GroupNotificationRules> {
  const [members, chat] = await Promise.all([
    chatDb.from('chat_members').select('user_id,notification_level').eq('chat_id', chatId),
    chatDb.from('chats').select('creator_user_id').eq('id', chatId).single(),
  ])
  if (members.error) throw members.error
  if (chat.error) throw chat.error
  if (!chat.data) throw new Error('Chat notification scope is unavailable')
  const levels: Record<string, NotificationLevel> = {}
  for (const row of members.data ?? []) {
    if (!['all', 'important', 'none'].includes(row.notification_level)) throw new Error('Invalid member notification level')
    levels[row.user_id] = row.notification_level as NotificationLevel
  }
  return { creatorId: chat.data.creator_user_id, levels }
}

const groupNotificationRules = replica({ name: 'groupNotificationRules', scope: 'account',
  read: (_owner: string, chatId: string) => readGroupNotificationRules(chatId), refreshOnFocus: true })

export function useGroupNotificationRules(chatId: string | null, sourceChatId: string | null, userId: string | null) {
  const reading = useReplica(groupNotificationRules, chatId ? [chatId] : null)
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const reload = useCallback(() => chatId ? groupNotificationRules.refresh(chatId) : Promise.resolve(), [chatId])
  useRoomAuthorityRevision({ chatId, sourceChatId, userId, isRoom: !!chatId, loadGroupCollab: reload, subscribeAccountRevision })
  return reading.state === 'value' && !reading.error ? reading.value : null
}
