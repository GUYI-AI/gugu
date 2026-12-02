import { useCallback } from 'react'
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import type { NotificationLevel } from '@gugu/core/shared/types/chat'
import type { GroupNotificationRules } from './groupNotificationRuleModel'
import { chatDb } from '@/lib/supabase'
import { replica, useReplica } from '@/lib/replica'

export type { GroupNotificationRules } from './groupNotificationRuleModel'

/**
 * Existing member-scoped SELECTs only. A visible topic is not necessarily a joined topic: absent rows stay unknown,
 * except one case the backend settles before delivery: in a topic, an @ of a source-line member who has no row of their
 * own joins them at the column default (chat.join_topic_participants), so `joinOnMention` lists who that applies to.
 */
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
  for (const row of members.data ?? []) {
    if (!['all', 'important', 'none'].includes(row.notification_level)) throw new Error('Invalid member notification level')
    levels[row.user_id] = row.notification_level as NotificationLevel
  }
  const joinOnMention: string[] = []
  if (chat.data.kind === 'topic' && chat.data.source_chat_id) {
    const source: PostgrestSingleResponse<{ user_id: string }[]> = await chatDb.from('chat_members').select('user_id').eq('chat_id', chat.data.source_chat_id)
    if (source.error) throw source.error
    for (const row of source.data ?? []) if (levels[row.user_id] === undefined) joinOnMention.push(row.user_id)
  }
  return { creatorId: chat.data.creator_user_id, levels, joinOnMention }
}

const groupNotificationRules = replica({ name: 'groupNotificationRules', scope: 'account',
  read: (_owner: string, chatId: string) => readGroupNotificationRules(chatId), refreshOnFocus: true })

export function useGroupNotificationRules(chatId: string | null) {
  const reading = useReplica(groupNotificationRules, chatId ? [chatId] : null)
  const reload = useCallback(() => chatId ? groupNotificationRules.refresh(chatId) : Promise.resolve(), [chatId])
  return { rules: reading.state === 'value' && !reading.error ? reading.value : null, reload }
}
