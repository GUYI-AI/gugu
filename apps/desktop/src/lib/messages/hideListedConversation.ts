import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { chatDb } from '../supabase'

type ReceiptIds = Record<'chat_id' | 'operation_id' | 'account_revision', string>
export type PersonalConversationStateReceipt = ReceiptIds & { hidden_at: string | null; cleared_at?: string }
export type PersonalConversationHiding = PersonalConversationStateReceipt & { hidden_at: string }
type HideReply = Partial<Record<keyof PersonalConversationHiding, unknown>> | null
export function confirmedHide<T extends HideReply>(data: T, chatId: string, operationId: string): data is T & ReceiptIds & { hidden_at: string } {
  return !!data && data.chat_id === chatId && data.operation_id === operationId && typeof data.hidden_at === 'string'
    && Number.isFinite(Date.parse(data.hidden_at)) && typeof data.account_revision === 'string' && /^(0|[1-9]\d*)$/.test(data.account_revision)
}

/** Temporary personal list state. Never dispatch through group-management or Agent-lifecycle APIs. */
export async function hideListedConversation(chatId: string, operationId: string): Promise<PersonalConversationHiding> {
  const { data, error }: PostgrestSingleResponse<HideReply> = await chatDb.rpc('hide_my_conversation', { p_chat_id: chatId, p_operation_id: operationId })
  if (error) throw new Error(error.message)
  if (!confirmedHide(data, chatId, operationId)) throw new Error('Conversation hiding was not confirmed')
  return { chat_id: data.chat_id, hidden_at: data.hidden_at, operation_id: data.operation_id, account_revision: data.account_revision }
}
