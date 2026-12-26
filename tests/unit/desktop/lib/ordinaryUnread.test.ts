// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { ordinaryUnread, countSends } from '@/lib/messages/ordinaryUnread'
import { publishRendererSession } from '@/lib/sessionPublication'
import { unreadLabel } from '@/lib/chatLineUnread'

const db = vi.hoisted(() => ({
  from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  neq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
  gt: vi.fn().mockReturnThis(), lte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(), abortSignal: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ chatDb: db }))

beforeEach(() => {
  vi.clearAllMocks()
  publishRendererSession('SIGNED_IN', { user: { id: 'viewer' }, access_token: 'fixture-only' } as Session)
})
afterEach(() => { publishRendererSession('SIGNED_OUT', null) })

it('counts only visible incoming main-line sends, merging files across pages and pushes', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ seq: i + 5, send_group_id: i >= 248 ? 'album' : null }))
  db.abortSignal.mockResolvedValueOnce({ data: rows }).mockResolvedValueOnce({
    data: [{ seq: 301, send_group_id: 'album' }, { seq: 307, send_group_id: null }],
  })
  const snapshot = await ordinaryUnread.fetch('room', 5, 308)
  expect(db.from).toHaveBeenCalledWith('messages_view')
  expect(db.select).toHaveBeenCalledWith('seq,send_group_id')
  expect(db.eq).toHaveBeenCalledWith('chat_id', 'room')
  expect(db.is).toHaveBeenCalledWith('deleted_at', null)
  expect(db.is).toHaveBeenCalledWith('thread_root_id', null)
  expect(db.not).toHaveBeenCalledWith('deleted_for_user_ids', 'cs', '["viewer"]')
  expect(db.eq).toHaveBeenCalledWith('is_imported_history_root', false)
  expect(db.neq).toHaveBeenCalledWith('sender_user_id', 'viewer')
  expect(db.gt.mock.calls).toEqual([['seq', 4], ['seq', 254]])
  expect(db.lte).toHaveBeenCalledWith('seq', 308)
  expect(countSends(['album', 'pair', 'pair', null], snapshot)).toBe(252)
  expect(countSends(['album', null], await ordinaryUnread.fetch('room', 5, 308))).toBe(251)
  expect(db.from).toHaveBeenCalledTimes(2)
})

it('stops paging once the displayed count overflows', async () => {
  for (let n = 0; n < 4; n++) db.abortSignal.mockResolvedValueOnce({
    data: Array.from({ length: 250 }, (_, i) => ({ seq: 250 * n + i + 1, send_group_id: null })),
  })
  const total = countSends([], await ordinaryUnread.fetch('large', 1, 30_000))
  expect(db.from).toHaveBeenCalledTimes(4)
  expect(total).toBe(1000)
  expect(unreadLabel(total)).toBe('…')
  expect(unreadLabel(999)).toBe(999)
})
