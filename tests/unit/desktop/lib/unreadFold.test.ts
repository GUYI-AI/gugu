// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { foldUnreadRows } = await import('../../../../apps/desktop/src/lib/chatProjection')

// TRANSITIONAL (PR 4 step b deletes the fold and this test with it): the old per-stream rows become the three fields.
const row = (over: Record<string, unknown>) => ({
  chat_id: 'c', stream_id: 'main:c', stream_kind: 'main', thread_root_id: null, message_id: 'm3', message_seq: 3,
  unread_count: 5, addressed_count: 2, first_addressed_message_id: 'm4', first_addressed_seq: 4, cursor_seq: 2, version: 1,
  is_marked_unread: false, ...over,
})

describe('the old unread rows folded into first_unread / calls / first_call', () => {
  it('takes where to land from the main line and keeps the totals the screen showed', () => {
    const folded = foldUnreadRows([
      row({ stream_id: 'thread:c:r', stream_kind: 'thread', thread_root_id: 'r', message_id: 't1', message_seq: 1, unread_count: 2, addressed_count: 1,
        first_addressed_message_id: 't1', first_addressed_seq: 1 }),
      row({}),
    ]).get('c')
    expect(folded).toEqual({ chat_id: 'c', first_unread: { message_id: 'm3', seq: 3 }, first_call: { message_id: 'm4', seq: 4 }, addressed: 3, total: 7 })
  })

  it('a chat with only thread unread has no main-line position to land on', () => {
    const folded = foldUnreadRows([row({ stream_kind: 'thread', thread_root_id: 'r', message_id: 't1', message_seq: 1 })]).get('c')
    expect(folded?.first_unread).toBeNull()
    expect(folded?.first_call).toBeNull()
  })

  it('a missing addressed_count is a protocol error', () => {
    expect(() => foldUnreadRows([row({ addressed_count: undefined })])).toThrow(/addressed_count/)
  })
})
