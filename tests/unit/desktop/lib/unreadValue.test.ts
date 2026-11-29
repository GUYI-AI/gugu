// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { unreadValue } = await import('../../../../apps/desktop/src/lib/chatProjection')

describe('a conversation\'s unread as the server gives it (delivery contract §2)', () => {
  it('reads list_rows\' nested positions and sync_snapshot attention\'s flat columns to the same value', () => {
    const expected = { chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 } }
    expect(unreadValue({ chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 } })).toEqual(expected)
    expect(unreadValue({ chat_id: 'c', first_unread_id: 'm3', first_unread_seq: '3', calls: '2', first_call_id: 'm5', first_call_seq: 5 })).toEqual(expected)
  })

  it('nothing unread is two empty positions and no calls', () => {
    expect(unreadValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null }))
      .toEqual({ chat_id: 'c', first_unread: null, calls: 0, first_call: null })
  })

  it('a row without calls, or with half a position, is a protocol error', () => {
    expect(() => unreadValue({ chat_id: 'c', first_unread: null, first_call: null })).toThrow(/calls/)
    expect(() => unreadValue({ chat_id: 'c', first_unread_id: 'm3', first_unread_seq: null, calls: 1 })).toThrow(/first_unread/)
  })
})
