// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { unreadCount } from '@/lib/messages/unreadCounts'
import { publishRendererSession } from '@/lib/sessionPublication'

const db = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ chatDb: db }))

const rows = (ids: string[], unread: number) => ({ data: ids.map(chat_id => ({ chat_id, unread })), error: null })

beforeEach(() => {
  vi.clearAllMocks()
  publishRendererSession('SIGNED_IN', { user: { id: 'viewer' }, access_token: 'fixture-only' } as Session)
})
afterEach(() => { publishRendererSession('SIGNED_OUT', null) })

it('asks once for the rows wanted together, at most 200 to a call', async () => {
  db.rpc.mockImplementation((_name, { p_chat_ids }: { p_chat_ids: string[] }) => Promise.resolve(rows(p_chat_ids, 3)))
  const ids = Array.from({ length: 201 }, (_, i) => `room-${i}`)
  expect(await Promise.all(ids.map(id => unreadCount.fetch(id, 1, 5)))).toEqual(ids.map(() => 3))
  expect(db.rpc.mock.calls.map(([name, args]) => [name, args.p_chat_ids.length])).toEqual([['unread_counts', 200], ['unread_counts', 1]])
})

it('asks again when the head moves, and has no number for a conversation the answer leaves out', async () => {
  db.rpc.mockResolvedValueOnce(rows(['room'], 1)).mockResolvedValueOnce(rows(['room'], 2)).mockResolvedValueOnce(rows([], 0))
  expect(await unreadCount.fetch('room', 10, 11)).toBe(1)
  expect(await unreadCount.fetch('room', 10, 12)).toBe(2)
  expect(await unreadCount.fetch('left', 0, 3)).toBeNull()
  expect(db.rpc).toHaveBeenCalledTimes(3)
})

it('says a failed read, and stops asking a server that has no such function', async () => {
  db.rpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'canceling statement' } })
  await expect(unreadCount.fetch('slow', 0, 1)).rejects.toMatchObject({ code: '57014' })
  db.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'no such function' } })
  expect(await unreadCount.fetch('old-server', 0, 1)).toBeNull()
  expect(await unreadCount.fetch('old-server', 0, 2)).toBeNull()
  expect(db.rpc).toHaveBeenCalledTimes(2)
})
