import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { chatDb } from '../supabase'
import { confirmedHide, type PersonalConversationHiding } from '../hideListedConversation'

type PersonalConversationClear = Required<PersonalConversationHiding>

/** Clears only the caller's visible history; group and Agent lifecycles are separate actions. */
export async function clearListedConversation(chatId: string, operationId: string): Promise<PersonalConversationClear> {
  const { data, error }: PostgrestSingleResponse<Partial<Record<keyof PersonalConversationClear, unknown>> | null> = await chatDb.rpc('delete_my_conversation', { p_chat_id: chatId, p_operation_id: operationId })
  if (error) throw new Error(error.message)
  if (!confirmedHide(data, chatId, operationId) || typeof data.cleared_at !== 'string' || !Number.isFinite(Date.parse(data.cleared_at)))
    throw new Error('Conversation deletion was not confirmed')
  return data as PersonalConversationClear
}
