import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { messageForUser } from '../userFacingError'
import { i18n } from '@/i18n'
import { chatDb } from '../supabase'
import {
  groupJoinDenialKey,
  latestAgentJoinRequestStatus,
  type AgentJoinRequestStatus,
} from '../groupAgentJoin'

/** 库里已知的入群拒绝用现有产品文案;其余保留拒绝方的原因。 */
export function groupJoinError(error: { message: string }): Error {
  const key = groupJoinDenialKey(error.message)
  return key
    ? new Error(i18n.t(key, { ns: 'messaging' }), { cause: error })
    : new Error(messageForUser(error), { cause: error })
}

/** 我替自己的 agent 发起过的入群请求(待审 / 已批准 / 已拒绝),每个 agent 取最近一条。 */
export async function listMyAgentJoinRequests(chatId: string): Promise<Map<string, AgentJoinRequestStatus>> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('list_my_agent_join_requests', { p_chat_id: chatId })
  if (error) throw new Error(messageForUser(error), { cause: error })
  return latestAgentJoinRequestStatus((data ?? []) as Array<{ agent_user_id: string; status: string }>)
}
