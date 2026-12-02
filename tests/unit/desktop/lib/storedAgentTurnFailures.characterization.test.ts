import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readStoredAgentTurnFailures } from '@/lib/storedAgentTurnFailures'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ identityDb: { rpc } }))

const createdAt = '2026-12-01T10:00:00.000Z'
const completedAt = '2026-12-01T10:00:01.000Z'
const fail = (agent: string, result: unknown, fields: Record<string, unknown> = {}) => ({
  id: `command-${agent}`, payload: { agent_user_id: agent }, status: 'error',
  created_at: createdAt, completed_at: completedAt, result, ...fields,
})

beforeEach(() => {
  vi.resetAllMocks()
})

describe('stored agent turn outcomes', () => {
  it('reads one chat and only the latest result for each tracked agent', async () => {
    rpc.mockResolvedValue({ error: null, data: [
      null,
      { id: 'new-success', payload: { agent_user_id: 'recovered' }, status: 'done' },
      fail('recovered', { reason: 'timeout', reply_notice: 'context' }),
      fail('latest', { reason: 'network', reply_notice: 'context' }),
      fail('latest', { reason: 'timeout', reply_notice: 'context' }),
      fail('inline', { reason: 'weeklyQuota', reply_notice: 'in-chat' }),
      fail('other', { reason: 'network', reply_notice: 'context' }),
    ] })
    const result = await readStoredAgentTurnFailures(
      { chatId: 'chat', threadRootId: 'thread' }, ['recovered', 'latest', 'inline'],
    )
    expect(rpc).toHaveBeenCalledExactlyOnceWith('read_agent_turn_outcomes', {
      p_chat_id: 'chat', p_thread_root_id: 'thread',
    })
    expect(result).toEqual({
      failures: [{
        agentUserId: 'latest', commandId: 'command-latest', reason: 'network',
        at: Date.parse(completedAt), revision: completedAt,
      }],
      recovered: ['recovered'],
    })
  })

  it('classifies legacy quota failures and preserves creation time when completion is missing', async () => {
    rpc.mockResolvedValue({ error: null, data: [
      fail('quota', { reason: null }, { completed_at: null, error: 'weekly quota exceeded' }),
      fail('context', { reply_notice: 'context' }, { error: 'ETIMEDOUT' }),
      fail('inline', { reply_notice: 'in-chat' }, { error: 'ETIMEDOUT' }),
      fail('unknown', { reason: 'new-host-code' }, { error: 'weekly quota exceeded' }),
    ] })
    const result = await readStoredAgentTurnFailures('any-chat', ['quota', 'context', 'inline', 'unknown'])
    expect(rpc).toHaveBeenCalledExactlyOnceWith('read_agent_turn_outcomes', {
      p_chat_id: null, p_thread_root_id: null,
    })
    expect(result.failures.map(({ agentUserId, reason, revision }) => ({ agentUserId, reason, revision }))).toEqual([
      { agentUserId: 'quota', reason: 'weeklyQuota', revision: createdAt },
      { agentUserId: 'context', reason: 'timeout', revision: completedAt },
    ])
  })
})
