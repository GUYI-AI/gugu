// @vitest-environment jsdom
// Cold review Q1418 on #5536: a message's wakes reach the drawn window whatever arrives first, a jump whose overlay read
// fails leaves its span to be read again, and a capped answer of wake rows is read on, never taken as "woke none".
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { deriveReadReceipt, deriveMessageSendState, mergeMessageState } from '@gugu/core/shared/ui/messageState'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { createReactHarness } from '../../../support/testHarness'

const me = 'aaaaaaaa-0000-4000-8000-000000000001', them = 'bbbbbbbb-0000-4000-8000-000000000002'
const state = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, asked: [] as string[][], fail: false, perMessage: 1, cap: Infinity, latest: [] as unknown[], ev: 100, end: 100, counts: [] as number[], waits: [] as unknown[] }))
vi.mock('@/lib/supabase', () => ({ identityDb: {}, dataClient: {}, chatDb: {
  from(table: string) {
    let asc = false, high = Infinity, low = 0, ids: string[] = []
    const query = {
      select: () => query, eq: () => query, not: () => query, is: () => query,
      gt: (_: string, n: number) => { low = n; return query }, lte: (_: string, n: number) => { high = n; return query },
      order: (_: string, opts?: { ascending: boolean }) => { if (opts) asc = opts.ascending; return query },
      limit: async (n: number) => ({ data: state.rows.filter(r => (r.seq as number) > low && (r.seq as number) <= high)
        .sort((a, b) => asc ? (a.seq as number) - (b.seq as number) : (b.seq as number) - (a.seq as number)).slice(0, n), error: null }),
      in: (_: string, list: string[]) => { ids = list; return query },
      // The other overlay tables are read as `await from(t).select(c).in(...)`.
      then: (resolve: (value: unknown) => unknown) => resolve({ data: table === 'message_agent_waits' ? state.waits : [], error: null }),
      range: async (from: number, to: number) => {
        if (table !== 'message_agent_wakes') throw new Error('unexpected range read of ' + table)
        state.asked.push(ids)
        if (state.fail) return { data: null, error: { message: 'synthetic network interruption' }, count: null }
        const all = ids.flatMap(message_id => Array.from({ length: state.perMessage }, (_, i) => ({ message_id, agent_user_id: 'a' + i })))
        // `counts`: what the server says in all, call by call, where a case makes it change or not be a count.
        const count = state.counts.length ? state.counts.shift()! : all.length
        return { data: all.slice(from, Math.min(to + 1, from + state.cap)), error: null, count }
      },
    }
    return query
  },
  async rpc(name: string, p: { p_tail_seq: number }) {
    if (name !== 'open_chat') throw new Error('unexpected ' + name)
    return { data: { ev: state.ev, latest_seq: state.end, view_v: 2, latest: p.p_tail_seq === state.end ? null : state.latest, changed: [], people: [], reads: [],
      room: { roster: { v: 1 }, settings: { v: 1 }, tasks: { v: 0 }, announcements: { v: 0 } } }, error: null }
  },
} }))
vi.mock('@/lib/conversationChannel', async original => ({ ...await original<object>(), conversationOpened: async () => {}, heldConversationEv: () => state.ev }))
vi.mock('@/lib/chat', () => ({ chatService: { getMessages: () => { throw new Error('unexpected remote page') } } }))
const { readMessageCoverage, ingestMessages, initializeMessages } = await import('@/lib/messageIngest')
const { messageWindow } = await import('@/lib/messageWindows')
const { messageFromChannelRow } = await import('@/lib/channelMessageRow')
const { writeIdempotentChatMessage } = await import('@/lib/messages/chatMessageWriter')
const { bindMessageWindows } = await import('@/store/chatDiskWindow')
const { ChatWindowCache } = await import('@/store/chatWindowCache')
const { confirmSentMessage } = await import('@/lib/imRepository')
const { channelMessageWrite } = await import('@/lib/conversationChannel')
const { openConversation } = await import('@/lib/conversationReads')
const { getUnreadLocatorWindow } = await import('@/lib/chatUnreadLocatorMessages')
const { ingestFetchedMessagePage } = await import('@/lib/messages/chatMessagePages')
const { useMessageDelivery } = await import('@/hooks/useMessageDelivery')

const raw = (i: number, mine = true, extra: Record<string, unknown> = {}) => ({ id: 'm' + i, seq: i, ev: i, chat_id: 'room', sender_user_id: mine ? me : them,
  content_type: 'text', content: 'synthetic', created_at: '2026-12-01T00:00:00Z', ...extra })
const wire = (i: number, extra: Record<string, unknown> = {}) => raw(i, true, { reactions: [], deliveries: [], delivery_blocks: [], ...extra })
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange', IDBKeyRange); initializeMessages(me)
  Object.assign(state, { rows: [], asked: [], fail: false, perMessage: 1, cap: Infinity, latest: [], ev: 100, end: 100, counts: [], waits: [] })
})
afterEach(() => vi.unstubAllGlobals())

/** The ring a window draws for one of my messages: one person read it all, the agents (a0…) read nothing. */
async function ring(line: MessageItem, agents = 1): Promise<[number | null, number | null, string]> {
  const harness = createReactHarness()
  let drawn: [number | null, number | null, string] = [null, null, '']
  function View() {
    const ids = Array.from({ length: agents }, (_, i) => 'a' + i)
    const seqs = { peer: 100, ...Object.fromEntries(ids.map(id => [id, 0])) }
    const recipientFacts = useMessageDelivery([line], Object.fromEntries(ids.map(id => [id, { id, type: 'agent' } as never])))
    const receipt = deriveReadReceipt(line, seqs, recipientFacts)
    drawn = [receipt?.readCount ?? null, receipt?.totalRecipients ?? null, deriveMessageSendState(line, seqs, recipientFacts)]
    return null
  }
  try { await harness.render(createElement(View)); return drawn } finally { harness.cleanup() }
}

it.each([
  ['the send\'s answer first', 'ack', []], ['the send\'s answer first', 'ack', ['a0']],
  ['the channel first', 'echo', []], ['the channel first', 'echo', ['a0']],
] as const)('%s (%s), waking %j: the bound window draws the ring', async (_name, first, wakes) => {
  const cache = new ChatWindowCache(me); bindMessageWindows(me, cache)
  const i = first === 'ack' ? 10 : 11
  const ack = await writeIdempotentChatMessage({ id: 'm' + i, chatId: 'room', senderUserId: me, content: 'synthetic', contentType: 'text', toUserIds: null,
    replyToMessageId: null, isWhisper: false },
  { rpc: async () => ({ data: { message: raw(i), reactions: [], deliveries: [], delivery_blocks: [] }, error: null }) } as never)
  const echo = messageFromChannelRow(wire(i, { wakes: [...wakes] }), me)!
  const confirm = () => confirmSentMessage({ accountId: me } as never, { clientMessageId: 'm' + i } as never, ack)
  const reflect = () => ingestMessages(me, { writes: [channelMessageWrite(echo)], channel: { chatId: 'room', from: i - 1, to: i } })
  await (first === 'ack' ? confirm() : reflect())
  await (first === 'ack' ? reflect() : confirm())
  const published = messageWindow(me, 'room')![0]!
  expect(published.wakes).toEqual(wakes)
  expect(await ring(cache.rows('room')[0]!)).toEqual(wakes.length ? [1, 2, 'sent'] : [1, 1, 'read'])
  expect(state.asked).toEqual([])
})

it('a jump whose wakes read fails stores nothing of its span: it is read again, and draws the ring then', async () => {
  state.rows = Array.from({ length: 100 }, (_, i) => raw(i + 1, i + 1 === 16))
  state.latest = state.rows.slice(70).map(r => ({ ...r, wakes: [], reactions: [], deliveries: [], delivery_blocks: [] }))
  await openConversation(me, 'room')
  state.fail = true
  await expect(getUnreadLocatorWindow('room', { message_id: 'm17', message_seq: 17 } as never, me)).rejects.toThrow('interruption')
  expect((await readMessageCoverage(me, 'room')).ranges.some(range => range.fromSeq <= 16 && range.toSeq >= 16)).toBe(false)
  state.fail = false
  const window = await getUnreadLocatorWindow('room', { message_id: 'm17', message_seq: 17 } as never, me)
  const mine = window.anchorRows.find(row => row.seq === 16)!
  expect(mine.wakes).toEqual(['a0'])
  expect(await ring(mine)).toEqual([1, 2, 'sent'])
})

it('wake rows past the server\'s cap are read on: the last message keeps all its agents', async () => {
  state.perMessage = 18
  state.cap = 1000
  const page = Array.from({ length: 60 }, (_, i) => raw(60 - i))
  const got = await ingestFetchedMessagePage(page as never, me, { chatId: 'room', ev: 100, limit: 60, beforeSeq: 61 })
  expect(got.at(-1)?.wakes).toHaveLength(18)
  expect(await ring(got.at(-1)!, 18)).toEqual([1, 19, 'sent'])
})

it('a page reads who my message still waits on; the channel\'s later row of it says when nobody', async () => {
  state.waits = [{ message_id: 'm60', agent_user_id: 'a0' }]
  const [read] = await ingestFetchedMessagePage([raw(60)] as never, me, { chatId: 'room', ev: 100, limit: 60, beforeSeq: 61 })
  expect(read!.waiting_agents).toEqual(['a0'])
  const later = messageFromChannelRow(wire(60, { ev: 101, wakes: ['a0'], waiting_agents: [] }), me)!.message!
  expect(mergeMessageState(read, later).waiting_agents).toEqual([])
})

// Q1418 round 2: a count that changes between pages (an agent removed meanwhile: 1,080 then 1,020), or that is not a count
// (the SDK reads `0-999/*` as NaN), refuses the read before the page or its coverage is stored.
it.each([['changes between pages', [1080, 1020]], ['is not a count', [Number.NaN]]] as const)('a wake count that %s refuses the page whole', async (_name, counts) => {
  state.perMessage = 18
  state.cap = 1000
  state.counts = [...counts]
  const page = Array.from({ length: 60 }, (_, i) => raw(60 - i))
  await expect(ingestFetchedMessagePage(page as never, me, { chatId: 'room', ev: 100, limit: 60, beforeSeq: 61 })).rejects.toThrow('not whole')
  expect((await readMessageCoverage(me, 'room')).ranges).toEqual([])
})
