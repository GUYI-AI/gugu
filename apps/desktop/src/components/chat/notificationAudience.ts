import { chatDb } from '@/lib/supabase'
import { replica } from '@/lib/replica'

export interface NotificationAudience {
  directed: boolean; everyone: boolean; everyoneAccepted: boolean
  recipientIds: string[]; activeIds: string[]; agentIds: string[]
  rawActiveCount: number; blockedCount: number
}

export const notificationAudience = replica({
  name: 'notificationAudience', scope: 'account', keep: 0, refreshOnFocus: true,
  read: async (_owner: string, chatId: string, recipientIds: string[] | null, replyId: string | null): Promise<NotificationAudience> => {
    const { data, error } = await chatDb.rpc('preview_message_notifications', {
      p_chat_id: chatId, p_to_user_ids: recipientIds, p_reply_to_message_id: replyId,
    })
    if (error) throw error
    if (!data) throw new Error('Notification recipients are unavailable')
    return data
  },
})
