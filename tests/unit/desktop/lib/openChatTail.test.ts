// @vitest-environment node
import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import { clearMessageWindows, initializeMessageWindows } from '../../../../apps/desktop/src/lib/messageWindows'
import type { ImMessageRange } from '../../../../apps/desktop/src/session/shared/core/im-messages'
import { openConversation, prepareUnreadOpen } from '../../../../apps/desktop/src/lib/conversationReads'

const mock = vi.hoisted(() => ({
  rpc: vi.fn(), coverage: vi.fn(), window: vi.fn(), ingest: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { rpc: mock.rpc }, dataClient: {}, identityDb: {},
}))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', async original => ({
  ...await original<object>(),
  readMessageCoverage: mock.coverage, ingestMessages: mock.ingest,
}))
vi.mock('../../../../apps/desktop/src/lib/messageWindows', async original => ({
  ...await original<object>(), messageWindow: mock.window,
}))

const sample = JSON.parse(readFileSync(new URL('../../../fixtures/delivery/conversation-reads.json', import.meta.url), 'utf8')).open_chat
const chatId = 'chat'
const page = { chatId, threadRootId: null, fromSeq: 50, toSeq: 79, ev: 80 }
const thread = { ...page, threadRootId: 'thread', toSeq: 120 }

beforeEach(() => {
  vi.clearAllMocks()
  mock.coverage.mockResolvedValue({ ranges: [page], viewV: 0 })
  mock.window.mockReturnValue(Array.from({ length: 30 }, (_, i) => ({ seq: 79 - i })))
  mock.rpc.mockResolvedValue({ data: { ...sample, latest: null, changed: [], people: [], latest_seq: 79, view_v: 0 } })
})

it('extends only the last main range when it holds the whole page at a known view', async () => {
  const ask = async (ranges: ImMessageRange[], n: number, viewV: number | null = 0) => {
    mock.rpc.mockClear()
    mock.coverage.mockResolvedValue({ ranges, viewV })
    mock.window.mockReturnValue(Array.from({ length: n }, (_, i) => ({ seq: 79 - i })))
    mock.rpc.mockResolvedValue({ data: { ...sample, latest: null, changed: [], people: [], latest_seq: 79, view_v: 0 } })
    await openConversation('viewer', chatId)
    expect(mock.rpc).toHaveBeenCalledTimes(1)
    return mock.rpc.mock.calls[0]![1]
  }
  const current = await ask([page, thread], 30)
  expect(current.p_tail_seq).toBe(79)
  expect(current.p_ranges).toEqual([
    { from_seq: 50, to_seq: 120, ev: 80 }, { from_seq: 50, to_seq: 79, ev: 80, extend_tail: true },
  ])
  expect((await ask([{ ...page, fromSeq: 1 }], 2)).p_ranges[0].extend_tail).toBe(true)
  expect((await ask([page], 29)).p_ranges[0]).not.toHaveProperty('extend_tail')
  const fresh = await ask([page], 30, null)
  expect(fresh.p_view_v).toBeNull()
  expect(fresh.p_ranges).toEqual([])
  expect(fresh.p_tail_seq).toBe(0)
  expect((await ask([thread], 30)).p_tail_seq).toBe(0)
  expect((await ask([], 0)).p_ranges).toEqual([])
})

it.each([true, false])('hands the clicked row to one reader whether the answer beats mount or not (%s)', async fast => {
  const click = prepareUnreadOpen('viewer', chatId)!
  expect(mock.coverage).toHaveBeenCalledOnce()
  expect(mock.rpc).not.toHaveBeenCalled()
  const early = click()!
  if (fast) await early.answer
  expect(mock.ingest).not.toHaveBeenCalled()
  await openConversation('viewer', chatId, early)
  expect(mock.coverage).toHaveBeenCalledOnce()
  expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('open_chat', expect.objectContaining({ p_tail_seq: 79 }))
  expect(mock.ingest).toHaveBeenCalledOnce()
})

it('drops an unclicked preparation across a change of account generation', async () => {
  const click = prepareUnreadOpen('viewer', chatId)!
  clearMessageWindows('viewer')
  initializeMessageWindows('viewer')
  expect(click()).toBeUndefined()
  expect(mock.rpc).not.toHaveBeenCalled()
  await openConversation('viewer', chatId)
  expect(mock.rpc).toHaveBeenCalledOnce()
})

it('never hands one account an answer obtained by another', async () => {
  const early = prepareUnreadOpen('viewer', chatId)!()!
  await early.answer
  await openConversation('another', chatId, early)
  expect(mock.rpc).toHaveBeenCalledTimes(2)
  expect(mock.ingest.mock.calls.map(([user]) => user)).toEqual(['another'])
})

it('reports an early read failure to the owner instead of silently issuing the request twice', async () => {
  mock.rpc.mockResolvedValueOnce({ error: { message: 'failed open' } })
  const early = prepareUnreadOpen('viewer', chatId)!()!
  await expect(openConversation('viewer', chatId, early)).rejects.toThrow('failed open')
  expect(mock.rpc).toHaveBeenCalledOnce()
  expect(mock.ingest).not.toHaveBeenCalled()
})

it.each([true, false])('discards a response claimed before the account reopened (early: %s)', async prepared => {
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  mock.rpc.mockImplementationOnce(async () => {
    started.resolve()
    await resume.promise
    return { data: { ...sample, latest: null, changed: [], people: [], latest_seq: 79, view_v: 0 } }
  })
  const early = prepared ? prepareUnreadOpen('viewer', chatId)!()! : undefined
  const pending = openConversation('viewer', chatId, early)
  await started.promise
  clearMessageWindows('viewer')
  initializeMessageWindows('viewer')
  resume.resolve()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(mock.ingest).not.toHaveBeenCalled()
})
