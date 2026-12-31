import type { MessageQuoteSource } from '@gugu/core/shared/ui/messageQuote'
import { chatDb } from '@/lib/supabase'
import { replica } from '@/lib/replica'
import type { TurnAnnotation } from '@gugu/core/shared/turnAnnotations'

export interface NotificationAudience {
  directed: boolean; everyone: boolean; everyoneAccepted: boolean
  recipientIds: string[]; activeIds: string[]; agentIds: string[]
  rawActiveCount: number; blockedCount: number
}

/** What a draft's comment is on, as the preview asks with it. */
export type CommentedOn = { fileItemId?: TurnAnnotation['fileItemId']; source?: MessageQuoteSource }

export const notificationAudience = replica({
  name: 'notificationAudience', scope: 'account', keep: 0,
  read: async (_owner: string, chatId: string, recipientIds: string[] | null, replyId: string | null, annotations: CommentedOn[] | null): Promise<NotificationAudience> => {
    const { data, error } = await chatDb.rpc('preview_message_notifications', {
      p_chat_id: chatId, p_to_user_ids: recipientIds, p_reply_to_message_id: replyId, p_annotations: annotations,
    })
    if (error) throw error
    if (!data) throw new Error('Notification recipients are unavailable')
    return data
  },
})

/**
 * People who left are no longer anyone a draft would notify: taken out of what is held, with nothing read. (An agent's
 * leaving moves counts this cannot tell, its blocked or listening state; that is asked again.)
 */
export function leftNotificationAudience(chatId: string, left: readonly string[]): void {
  const gone = new Set(left)
  const keep = (ids: string[]) => ids.filter(id => !gone.has(id))
  for (const { args, reading } of notificationAudience.entries(chatId)) {
    // One still being read may answer from before they left: asked again (the composer draws no partial list meanwhile).
    if (reading.state === 'value') notificationAudience.set(args, { ...reading.value, recipientIds: keep(reading.value.recipientIds) })
    else void notificationAudience.refresh(...args)
  }
}
