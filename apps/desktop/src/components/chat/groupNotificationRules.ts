import { useCallback } from 'react'
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { NotificationLevel } from '@gugu/core/shared/types/chat'
import type { GroupNotificationRules } from './groupNotificationRuleModel'
import { chatDb } from '@/lib/supabase'
import { replica, useReplica } from '@/lib/replica'

export type { GroupNotificationRules } from './groupNotificationRuleModel'

// Members visible only on a topic's source line get the default row on @ via chat.join_topic_participants.
async function readGroupNotificationRules(chatId: string): Promise<GroupNotificationRules> {
  const [members, chat]: [
    PostgrestSingleResponse<{ user_id: string; notification_level: string }[]>,
    PostgrestSingleResponse<{ creator_user_id: GroupNotificationRules['creatorId']; kind: string; source_chat_id: string | null }>,
  ] = await Promise.all([
    chatDb.from('chat_members').select('user_id,notification_level').eq('chat_id', chatId),
    chatDb.from('chats').select('creator_user_id,kind,source_chat_id').eq('id', chatId).single(),
  ])
  if (members.error) throw members.error
  if (chat.error) throw chat.error
  if (!chat.data) throw new Error('Chat notification scope is unavailable')
  const levels: Record<string, NotificationLevel> = {}
  for (const { user_id, notification_level } of members.data ?? []) {
    if (notification_level !== 'all' && notification_level !== 'important' && notification_level !== 'none') throw new Error('Invalid member notification level')
    levels[user_id] = notification_level
  }
  const { creator_user_id: creatorId, kind, source_chat_id: sourceId } = chat.data
  if (kind !== 'topic' || !sourceId) return { creatorId, levels, joinOnMention: [] }
  const source: PostgrestSingleResponse<{ user_id: string }[]> = await chatDb.from('chat_members').select('user_id').eq('chat_id', sourceId)
  if (source.error) throw source.error
  return { creatorId, levels, joinOnMention: (source.data ?? []).filter(row => !Object.hasOwn(levels, row.user_id)).map(row => row.user_id) }
}

const groupNotificationRules = replica({ name: 'groupNotificationRules', scope: 'account',
  read: (_owner: string, chatId: string) => readGroupNotificationRules(chatId), refreshOnFocus: true })

export function useGroupNotificationRules(chatId: string | null) {
  const reading = useReplica(groupNotificationRules, chatId ? [chatId] : null)
  const reload = useCallback(() => chatId ? groupNotificationRules.refresh(chatId) : Promise.resolve(), [chatId])
  return { rules: reading.state === 'value' && !reading.error ? reading.value : null, reload }
}
