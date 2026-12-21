// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import type { ImMessageRange } from '../../../../apps/desktop/src/session/shared/core/im-messages'
import { openConversation } from '../../../../apps/desktop/src/lib/conversationReads'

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

it('extends only the last main range when it holds the whole page at a known view', async () => {
  const ask = async (ranges: ImMessageRange[], n: number, viewV: number | null = 0) => {
    mock.rpc.mockClear()
    mock.coverage.mockResolvedValue({ ranges, viewV })
    mock.window.mockReturnValue(Array.from({ length: n }, (_, i) => ({ seq: 79 - i })))
    mock.rpc.mockResolvedValue({ data: { ...sample, latest: null, changed: [], people: [], latest_seq: 79, view_v: 0 } })
    await openConversation('viewer', chatId)
    return mock.rpc.mock.calls.at(-1)![1]
  }
  const current = await ask([page, thread], 30)
  expect(current.p_tail_seq).toBe(79)
  expect(current.p_ranges).toEqual([
    { from_seq: 50, to_seq: 120, ev: 80 }, { from_seq: 50, to_seq: 79, ev: 80, extend_tail: true },
  ])
  expect((await ask([{ ...page, fromSeq: 1 }], 2)).p_ranges[0].extend_tail).toBe(true)
  expect((await ask([page], 29)).p_ranges[0]).not.toHaveProperty('extend_tail')
  const fresh = await ask([page], 30, null)
  expect(mock.rpc).toHaveBeenCalledTimes(2)
  expect(mock.rpc.mock.calls[0][1].p_ranges).toEqual([{ from_seq: 50, to_seq: 79, ev: 80 }])
  expect(fresh.p_ranges).toEqual([])
  expect(fresh.p_tail_seq).toBe(0)
  expect((await ask([thread], 30)).p_tail_seq).toBe(0)
  expect((await ask([], 0)).p_ranges).toEqual([])
})
