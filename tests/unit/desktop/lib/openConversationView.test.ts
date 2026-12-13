// @vitest-environment node
// @@@view-v: an open whose view changed is read again from nothing, and what is drawn is replaced in one write, never
// emptied first (mac1 group 9: the whole list was gone for 1.4–1.8 s between the two answers).
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
const ingest = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { rpc }, dataClient: {}, identityDb: {} }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: ingest,
  readMessageCoverage: async () => ({ viewV: 0, ranges: [{ chatId: CHAT, threadRootId: null, fromSeq: 1, toSeq: 3, ev: 5 }] }) }))
vi.mock('../../../../apps/desktop/src/lib/imRepository', () => ({ openedImRepository: async () => ({ putIdentities: async () => {} }) }))
const { openConversation } = await import('../../../../apps/desktop/src/lib/conversationReads')
const samples = JSON.parse(readFileSync(new URL('../../../fixtures/delivery/conversation-reads.json', import.meta.url), 'utf8'))
const CHAT = '99999999-0000-4000-8000-0000000000a1'

it('a changed view stores nothing of the ranged answer; the read from nothing drops and writes in one batch', async () => {
  rpc.mockResolvedValueOnce({ data: { ...samples.open_chat, view_v: 1, latest: null, changed: [] }, error: null })
    .mockResolvedValueOnce({ data: { ...samples.open_chat, view_v: 1 }, error: null })
  const opened = await openConversation('bbbbbbbb-0000-4000-8000-000000000002', CHAT)
  expect(rpc.mock.calls.map(([, args]) => (args as { p_ranges: unknown[] }).p_ranges.length)).toEqual([1, 0])
  expect(ingest).toHaveBeenCalledTimes(1)
  const [[, batch]] = ingest.mock.calls as unknown as Array<[string, { writes: Array<{ type: string }> }]>
  expect(batch.writes[0]).toEqual({ type: 'chatAccess', access: { chatId: CHAT, viewV: 1 } })
  expect(batch.writes.some(write => write.type === 'put')).toBe(true)
  expect(opened.viewV).toBe(1)
})
