// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { lineValue } = await import('../../../../apps/desktop/src/lib/chatProjection')

describe('a conversation\'s list line as the server gives it (delivery contract §2, §4)', () => {
  it('reads a row as list_rows and sync_snapshot attention both give it', () => {
    expect(lineValue({ chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 }, latest_seq: 7, head_seq: 12 }, null))
      .toEqual({ chat_id: 'c', preview: null, latest_seq: 7, first_unread: { message_id: 'm3', seq: 3 }, calls: 2, first_call: { message_id: 'm5', seq: 5 },
        order: 12, seen_seq: 7, origin: 'read' })
  })

  it('reads the most recent addressed message independently of the newest ordinary preview', () => {
    const latest = { chat_id: 'c', message_id: 'm5', seq: 5, created_at: '2026-01-02T00:00:00Z', preview: 'please read' }
    const row = { chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, calls: 2,
      first_call: { message_id: 'm3', seq: 3 }, latest_call: latest, latest_seq: 7, head_seq: 12 }
    expect(lineValue(row, null).latest_call).toEqual(latest)
    expect(() => lineValue({ ...row, latest_call: { ...latest, chat_id: 'other' } }, null)).toThrow(/conversation c/)
  })

  it('a direct chat has no head channel: it is ordered by its latest seq', () => {
    expect(lineValue({ chat_id: 'd', first_unread: null, calls: 0, first_call: null, latest_seq: 9, head_seq: null }, null)).toMatchObject({ order: 9, seen_seq: 9 })
  })

  it('nothing unread is two empty positions and no calls', () => {
    expect(lineValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null, latest_seq: 0, head_seq: 0 }, null))
      .toMatchObject({ first_unread: null, calls: 0, first_call: null })
  })

  it('a row without calls, or with half a position, is a protocol error', () => {
    expect(() => lineValue({ chat_id: 'c', first_unread: null, first_call: null, latest_seq: 1 }, null)).toThrow(/calls/)
    expect(() => lineValue({ chat_id: 'c', first_unread: null, calls: 0, first_call: null }, null)).toThrow(/latest_seq/)
    expect(() => lineValue({ chat_id: 'c', first_unread: { message_id: 'm3', seq: null }, first_call: null, calls: 1, latest_seq: 3 }, null)).toThrow(/first_unread/)
  })
})
