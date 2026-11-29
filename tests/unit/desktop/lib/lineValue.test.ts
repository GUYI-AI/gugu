// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { lineValue } = await import('../../../../apps/desktop/src/lib/chatProjection')

describe('a conversation\'s list line as the server gives it (delivery contract §2, §4)', () => {
  it('reads list_rows\' nested positions and sync_snapshot attention\'s flat columns to the same value', () => {
    const expected = { chat_id: 'c', preview: null, latest_seq: 7, first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 },
      order: 12, news_seq: 7, call_seq: 7, origin: 'read', channel_v: 4 }
    expect(lineValue({ chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 }, latest_seq: 7, head_seq: 12, channel_v: 4 }, null)).toEqual(expected)
    expect(lineValue({ chat_id: 'c', first_unread_id: 'm3', first_unread_seq: '3', calls: '2', first_call_id: 'm5', first_call_seq: 5, latest_seq: '7', head_seq: '12', channel_v: '4' }, null)).toEqual(expected)
  })

  it('a direct chat has no head channel: it is ordered by its latest seq', () => {
    expect(lineValue({ chat_id: 'd', first_unread: null, calls: 0, first_call: null, latest_seq: 9, head_seq: null, channel_v: 1 }, null)).toMatchObject({ order: 9, news_seq: 9 })
  })

  it('nothing unread is two empty positions and no calls', () => {
    expect(lineValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null, latest_seq: 0, head_seq: 0, channel_v: 1 }, null))
      .toMatchObject({ first_unread: null, calls: 0, first_call: null })
  })

  it('a row without calls, or with half a position, is a protocol error', () => {
    expect(() => lineValue({ chat_id: 'c', first_unread: null, first_call: null, latest_seq: 1 }, null)).toThrow(/calls/)
    expect(() => lineValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null }, null)).toThrow(/latest_seq/)
    expect(() => lineValue({ chat_id: 'c', first_unread_id: 'm3', first_unread_seq: null, calls: 1, latest_seq: 3, channel_v: 1 }, null)).toThrow(/first_unread/)
    expect(() => lineValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null, latest_seq: 1 }, null)).toThrow(/channel_v/)
  })
})
