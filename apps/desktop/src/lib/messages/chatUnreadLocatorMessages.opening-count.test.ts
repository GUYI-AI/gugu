import { beforeEach, expect, it, vi } from 'vitest'
import { addUnreadOpeningUnits, countUnreadAtOpening } from './chatUnreadLocatorMessages'

const { query, limit } = vi.hoisted(() => ({
  query: vi.fn(), limit: vi.fn(),
}))
vi.mock('../supabase', () => ({
  chatDb: { from: (table: string) => {
    query('from', table)
    const chain: Record<string, (...args: unknown[]) => unknown> = {}
    for (const method of ['select', 'eq', 'is', 'not', 'or', 'gt', 'lt', 'order']) chain[method] = (...args) => {
      query(method, ...args)
      return chain
    }
    return Object.assign(chain, { limit })
  } },
}))
vi.mock('../messageIngest', () => ({ heldMessageEv: vi.fn(), ingestMessagePage: vi.fn() }))
vi.mock('../chatMessageRevalidation', () => ({ applyMessageOverlays: vi.fn() }))

const viewer = '4ac02278-f552-4b81-99ed-d1648d6415c1'
const other = 'someone'
const row = (seq: number) => ({ id: `m${seq}`, seq, sender_user_id: other })

beforeEach(() => { query.mockReset(); limit.mockReset() })

it('counts displayed logical messages, not sequence gaps, held-delivery rows or extra files', () => {
  const seen = new Set<string>()
  addUnreadOpeningUnits([
    row(8), { ...row(11), sender_user_id: viewer }, { ...row(17), send_group_id: 'files' },
    { ...row(18), send_group_id: 'files' }, { ...row(22), sender_user_id: null },
    { ...row(24), content_type: 'system', client_message_id: 'turn-failure:m24:undelivered' },
    { ...row(100), sender_user_id: null, via_webhook: 'fixture', to_user_ids: [viewer] },
    { ...row(101), sender_user_id: null, via_webhook: 'fixture', to_user_ids: [other] },
    { ...row(103), sender_user_id: null, via_webhook: 'fixture', to_user_ids: ['*'] },
  ], viewer, seen)
  expect([...seen]).toEqual(['row:m8', 'album:files', 'row:m100', 'row:m103'])
})

it('uses only authorized visible main-stream metadata in the captured range, and stops as soon as it proves 99+', async () => {
  limit.mockResolvedValueOnce({ data: Array.from({ length: 128 }, (_, index) => row(index + 10)), error: null })
  expect(await countUnreadAtOpening('room', viewer, 10, 350, () => true)).toBe(100)
  expect(limit).toHaveBeenCalledOnce()
  expect(query.mock.calls).toEqual([
    ['from', 'messages_view'],
    ['select', 'id,seq,sender_user_id,via_webhook,reply_to_sender_user_id,to_user_ids,content_type,client_message_id,send_group_id'],
    ['eq', 'chat_id', 'room'], ['is', 'deleted_at', null], ['not', 'deleted_for_user_ids', 'cs', JSON.stringify([viewer])],
    ['is', 'thread_root_id', null], ['eq', 'is_imported_history_root', false],
    ['or', `sender_user_id.neq.${viewer},via_webhook.not.is.null`],
    ['gt', 'seq', 9], ['lt', 'seq', 350], ['order', 'seq'],
  ])
})

it('seeks strictly after the last visible sequence and stops reading after a stale opening', async () => {
  let live = true
  limit.mockResolvedValueOnce({ data: Array.from({ length: 128 }, (_, index) => ({ ...row(index + 10), send_group_id: 'files' })), error: null })
  limit.mockImplementationOnce(async () => { live = false; return { data: [], error: null } })
  expect(await countUnreadAtOpening('room', viewer, 10, 350, () => live)).toBe(1)
  expect(query.mock.calls.filter(call => call[0] === 'gt')).toEqual([['gt', 'seq', 9], ['gt', 'seq', 137]])
  expect(limit).toHaveBeenCalledTimes(2)
  query.mockClear()
  expect(await countUnreadAtOpening('room', viewer, 10, 350, () => false)).toBe(0)
  expect(query).not.toHaveBeenCalled()
})
