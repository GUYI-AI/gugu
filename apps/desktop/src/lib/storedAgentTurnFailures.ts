import { AGENT_FAILURE_REASONS } from '@gugu/core/shared/agentQuotaReason'
import type { AgentTurnFailure } from './agentTurnFailure'
import { identityDb } from './supabase'

export type StoredAgentTurnFailure = AgentTurnFailure & { revision: string }

/** 每位 Agent 只认当前聊天/话题的最新投递；后来的成功或重试会盖掉以前的失败。只读这些 agent:离开的 agent 不会再有投递来盖掉它的失败。 */
function storedAgentTurnFailures(rows: unknown[], agentIds: readonly string[]): StoredAgentTurnFailure[] {
  const failures: StoredAgentTurnFailure[] = []
  for (const { id, row } of latestAgentRows(rows, agentIds)) {
    if (row.status !== 'error' || typeof row.id !== 'string') continue
    const result = row.result && typeof row.result === 'object' ? row.result as Record<string, unknown> : null
    // 宿主在聊天里说过的（in-chat）由聊天说；只认它留给 composer 的（context），原因是宿主落的码。
    const recorded = AGENT_FAILURE_REASONS.find((known) => known === result?.reason)
    const reason = recorded && result?.reply_notice === 'context' ? recorded : null
    if (!reason) continue
    const revision = typeof row.completed_at === 'string' ? row.completed_at : String(row.created_at ?? '')
    const detail = reason === 'generic' && typeof row.error === 'string' && row.error.trim() ? row.error.trim() : undefined
    failures.push({ agentUserId: id, commandId: row.id, reason, ...(detail ? { detail } : {}), at: Date.parse(revision), revision })
  }
  return failures
}

/** 最新一次投递已成功的 Agent：额度/模型类的「关掉别再提醒」到这里解除。 */
function storedAgentRecoveries(rows: unknown[], agentIds: readonly string[]): string[] {
  const recovered: string[] = []
  for (const { id, row } of latestAgentRows(rows, agentIds)) {
    if (row.status === 'done') recovered.push(id)
  }
  return recovered
}

function* latestAgentRows(rows: unknown[], agentIds: readonly string[]) {
  const seen = new Set<string>()
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const payload = row.payload && typeof row.payload === 'object' ? row.payload as Record<string, unknown> : null
    const id = payload?.agent_user_id
    if (typeof id !== 'string' || !agentIds.includes(id) || seen.has(id)) continue
    seen.add(id)
    yield { id, row }
  }
}

/** Where the failures are read: one chat line (the chat's composer), or every line of these agents (their task page). */
export type StoredFailureScope = { chatId: string } | 'any-chat'

export async function readStoredAgentTurnFailures(scope: StoredFailureScope, agentIds: readonly string[]) {
  // A null chat reads the latest delivery per agent over every chat (gugu-supabase: read_agent_turn_outcomes with p_chat_id null).
  const { data, error } = await identityDb.rpc('read_agent_turn_outcomes', {
    p_chat_id: scope === 'any-chat' ? null : scope.chatId,
    p_thread_root_id: null,
  })
  if (error) throw new Error(error.message)
  return { failures: storedAgentTurnFailures(data ?? [], agentIds), recovered: storedAgentRecoveries(data ?? [], agentIds) }
}
