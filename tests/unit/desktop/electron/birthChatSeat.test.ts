// A session created in a group is not seated there until the join succeeds: its opening context and session_get read the
// same roster facts, and a failed join says why.
import { describe, expect, it } from 'vitest'
import { birthChatSeat } from '../../../../apps/desktop/electron/session/main/core/sessionpage/sessionpage-session-agent'
import { buildSessionpageChatContextBlock } from '../../../../apps/desktop/src/session/shared/prompt-injection'

const GROUP = '0b3fc155-0000-4000-8000-000000000001'
const record = (cache: Record<string, unknown>) => ({ cache }) as Parameters<typeof birthChatSeat>[0]

describe('birth chat seat', () => {
  it('is a seat only once the landed identity joined the chat', () => {
    expect(birthChatSeat(record({ sessionpage_group_chat_id: GROUP, sessionpage_cloud_identity_state: 'ready' }), GROUP))
      .toEqual({ chatId: GROUP, membership: 'member' })
    // Rows from before identities carried a state landed long ago.
    expect(birthChatSeat(record({ sessionpage_group_chat_id: GROUP }), GROUP)).toEqual({ chatId: GROUP, membership: 'member' })
    expect(birthChatSeat(record({ sessionpage_group_chat_id: GROUP, sessionpage_cloud_identity_state: 'pending' }), GROUP))
      .toEqual({ chatId: GROUP, membership: 'unconfirmed' })
  })

  it('names the chat it was created in, unconfirmed, while the join waits or after it failed, with the failure\'s reason', () => {
    expect(birthChatSeat(record({ sessionpage_group_chat_id: '' }), GROUP)).toEqual({ chatId: GROUP, membership: 'unconfirmed' })
    expect(birthChatSeat(record({ sessionpage_group_chat_id: '', sessionpage_birth_group_join_failed: { chatId: GROUP, reason: 'member_limit_reached' } }), GROUP))
      .toEqual({ chatId: GROUP, membership: 'unconfirmed', joinFailure: 'member_limit_reached' })
    // A failure recorded for another chat is not this chat's.
    expect(birthChatSeat(record({ sessionpage_birth_group_join_failed: { chatId: 'other', reason: 'x' } }), GROUP))
      .toEqual({ chatId: GROUP, membership: 'unconfirmed' })
    expect(birthChatSeat(null, null)).toBeNull()
  })

  it('the opening context claims membership only for a seat, and gives a failed join\'s reason', () => {
    expect(buildSessionpageChatContextBlock({ chatId: GROUP, membership: 'member' })).toContain('and is a member of it')
    const failed = buildSessionpageChatContextBlock({ chatId: GROUP, membership: 'unconfirmed', joinFailure: 'member_limit_reached' })
    expect(failed).not.toContain('and is a member of it')
    expect(failed).toContain('Joining it failed: member_limit_reached. You are not a member')
    expect(buildSessionpageChatContextBlock({ chatId: GROUP, membership: 'unconfirmed' })).not.toContain('Joining it failed')
  })
})
