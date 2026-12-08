import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { turnFailureMarker } from '@gugu/core/shared/ui/systemNotice'
import { projectTurnFailureMessages } from '../../../../apps/desktop/src/lib/projectTurnFailureMessages'
import { message } from '../../../support/testHarness'

function failure(id: string, seq: number, reason: Parameters<typeof turnFailureMarker>[1] = 'network', extra: Partial<MessageItem> = {}) {
  return message({ id, seq, chat_id: 'group', sender_user_id: 'agent', is_mine: false, content_type: 'system',
    client_message_id: turnFailureMarker(id, reason), reply_to_message_id: 'source', ...extra })
}
function reply(id: string, seq: number, extra: Partial<MessageItem> = {}) {
  return message({ id, seq, chat_id: 'group', sender_user_id: 'agent', is_mine: false, content_type: 'text', ...extra })
}

describe('one group reply per unresolved Agent failure incident', () => {
  it('moves the merged failure after intervening members and keeps only its newest time/cause', () => {
    const rows = [failure('first', 1), reply('other', 2, { sender_user_id: 'human' }), failure('second', 3, 'quota')]
    const projected = projectTurnFailureMessages(rows)
    expect(projected.map(row => row.id)).toEqual(['other', 'second'])
    expect(projected[1]).toMatchObject({ client_message_id: turnFailureMarker('second', 'quota'), reply_to_message_id: null, turnFailure: { count: 2, recovered: false } })
    expect(rows[0]!.reply_to_message_id).toBe('source')
    expect(projectTurnFailureMessages(structuredClone(rows))).toEqual(projected)
  })

  it.each(['quota', 'modelUnavailable', 'authentication', 'rateLimited', 'network', 'timeout'] as const)('collapses %s only when the same Agent successfully replies', reason => {
    const first = failure('failure', 1, reason)
    const other = reply('other-agent', 2, { sender_user_id: 'other' })
    expect(projectTurnFailureMessages([first, other])[0]!.turnFailure?.recovered).toBe(false)
    expect(projectTurnFailureMessages([first, other, reply('success', 3)])[0]!.turnFailure).toEqual({ count: 1, recovered: true })
  })

  it('starts a new incident after success, while keeping threads and Agents separate', () => {
    const rows = [failure('first', 1), failure('thread', 2, 'network', { thread_root_id: 'topic' }),
      failure('other-agent', 3, 'network', { sender_user_id: 'other' }), reply('success', 4), failure('new', 5)]
    const projected = projectTurnFailureMessages(rows)
    expect(projected.map(row => [row.id, row.turnFailure])).toEqual([
      ['first', { count: 1, recovered: true }], ['thread', { count: 1, recovered: false }],
      ['other-agent', { count: 1, recovered: false }], ['success', undefined], ['new', { count: 1, recovered: false }],
    ])
    expect(projected[4]!.reply_to_message_id).toBe('source')
  })

  it('keeps each person\'s answer apart, with its quote, and recovers them all with the Agent\'s next reply', () => {
    const rows = [failure('to-a', 1, 'fiveHourQuota', { to_user_ids: ['a'], reply_to_message_id: 'from-a' }),
      failure('to-b', 2, 'fiveHourQuota', { to_user_ids: ['b'], reply_to_message_id: 'from-b' })]
    expect(projectTurnFailureMessages(rows).map(row => [row.id, row.reply_to_message_id, row.turnFailure])).toEqual([
      ['to-a', 'from-a', { count: 1, recovered: false }], ['to-b', 'from-b', { count: 1, recovered: false }],
    ])
    expect(projectTurnFailureMessages([...rows, reply('success', 3)]).map(row => row.turnFailure?.recovered)).toEqual([true, true, undefined])
  })

  it('does not recover from a pending, failed, retracted or different-thread message', () => {
    for (const extra of [{ seq: 0 }, { local_send_state: 'failed' as const }, { local_send_state: 'sending' as const },
      { retracted_at: '2026-12-03T00:00:00Z' }, { thread_root_id: 'other' }]) {
      expect(projectTurnFailureMessages([failure('f', 1), reply('not-success', 2, extra)])[0]!.turnFailure?.recovered).toBe(false)
    }
  })
})
