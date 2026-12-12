import { expect, it, vi } from 'vitest'
import { readListMemberships } from '../../../../apps/desktop/src/lib/messages/readListMemberships'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc } }))

it('reads past the server row cap before treating any requested membership as absent', async () => {
  const first = { chat_id: 'group-a', user_id: 'one' }
  const last = { chat_id: 'group-a', user_id: 'two' }
  const missingChat = { chat_id: 'group-b', user_id: 'one' }
  const responses = [
    { count: 3, data: [first, last], error: null },
    { count: 1, data: [missingChat], error: null },
  ]
  const or = vi.fn().mockReturnThis()
  rpc.mockImplementation(() => ({
    order: vi.fn().mockReturnThis(), or, abortSignal: () => Promise.resolve(responses.shift()),
  }))
  const nextPage = vi.fn()
  expect(await readListMemberships(['group-a', 'group-b'], new AbortController().signal, nextPage))
    .toEqual([first, last, missingChat])
  expect(or).toHaveBeenCalledWith('chat_id.gt."group-a",and(chat_id.eq."group-a",user_id.gt."two")')
  expect(nextPage).toHaveBeenCalledExactlyOnceWith(1)
})
