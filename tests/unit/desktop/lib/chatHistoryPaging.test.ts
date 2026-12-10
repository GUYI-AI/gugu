import { beforeEach, expect, it, vi } from 'vitest'

const database = vi.hoisted(() => ({
  from: vi.fn(), heldMessageEv: vi.fn(), ingest: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ chatDb: { from: database.from }, dataClient: {}, identityDb: {} }))
vi.mock('@/lib/messageIngest', () => ({ heldMessageEv: database.heldMessageEv, ingestMessages: vi.fn() }))
vi.mock('@/lib/chatMessagePages', () => ({ ingestFetchedMessagePage: database.ingest }))

const { chatService } = await import('@/lib/chat')

const raw = [{ id: 'msg-1', seq: 42 }]
const normalized = [{ id: 'msg-1', seq: 42, content: 'Hello' }]
const query = {
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
  not: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), lt: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(), limit: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  database.from.mockReturnValue(query)
  database.heldMessageEv.mockResolvedValue(12)
  query.limit.mockResolvedValue({ data: raw, error: null })
  database.ingest.mockResolvedValue(normalized)
})

it('loads strictly older history from the newest eligible row and sends the watermark with the result', async () => {
  await expect(chatService.getMessages('chat-1', 'user-1', 'loadOlder', 10, 43)).resolves.toEqual(normalized)
  expect(database.from).toHaveBeenCalledExactlyOnceWith('messages_view')
  expect(query.eq.mock.calls).toEqual([['chat_id', 'chat-1'], ['is_imported_history_root', false]])
  expect(query.is.mock.calls).toEqual([['deleted_at', null], ['thread_root_id', null]])
  expect(query.not).toHaveBeenCalledExactlyOnceWith('deleted_for_user_ids', 'cs', '["user-1"]')
  expect(query.lt).toHaveBeenCalledExactlyOnceWith('seq', 43)
  expect(query.gt).not.toHaveBeenCalled()
  expect(query.order).toHaveBeenCalledExactlyOnceWith('seq', { ascending: false })
  expect(query.limit).toHaveBeenCalledExactlyOnceWith(10)
  expect(database.ingest).toHaveBeenCalledExactlyOnceWith(raw, 'user-1', {
    chatId: 'chat-1', ev: 12, limit: 10, beforeSeq: 43, afterSeq: undefined,
  })
})

it('loads newer messages from the first gap and leaves a failed page out of the store', async () => {
  query.limit.mockResolvedValueOnce({ data: null, error: { message: 'history unavailable' } })
  await expect(chatService.getMessages('chat-1', 'user-1', 'loadNewer', 10, undefined, 0)).rejects.toThrow('history unavailable')
  expect(query.gt).toHaveBeenCalledExactlyOnceWith('seq', 0)
  expect(query.lt).not.toHaveBeenCalled()
  expect(query.order).toHaveBeenCalledExactlyOnceWith('seq', { ascending: true })
  expect(database.ingest).not.toHaveBeenCalled()
})
