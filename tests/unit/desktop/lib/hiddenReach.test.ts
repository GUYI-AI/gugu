// @vitest-environment jsdom
// @@@hidden-reach — a whisper reaches its two people on two channels: `hidden {ev, seq}` on the conversation's, its row
// on their own. The open conversation shows it once both are here, in either order, without waiting for a later message.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
// The line is handed its connection here; the document's own is not made.
vi.mock('../../../../apps/desktop/src/lib/connection', () => ({}))
// Spied so a case can wait for the very ingest its `hidden` event started, window reads and publishes included.
vi.mock('../../../../apps/desktop/src/lib/messageIngest', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/lib/messageIngest')>()
  return { ...actual, ingestMessages: vi.fn(actual.ingestMessages) }
})
const { attachChatLine } = await import('../../../../apps/desktop/src/lib/chatLineChannel')
const { attachMyCopies } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { createClock } = await import('../../../../apps/desktop/src/lib/connection/clock')
const { ingestMessages, initializeMessages, readMessageCoverage, retireClosedMessageAccount } = await import('../../../../apps/desktop/src/lib/messageIngest')
const { messageWindow, publishMessageWindows } = await import('../../../../apps/desktop/src/lib/messageWindows')
type Connection = NonNullable<Parameters<typeof attachChatLine>[1]>

const ME = 'bbbbbbbb-0000-4000-8000-000000000002', PEER = 'aaaaaaaa-0000-4000-8000-000000000001'
const CHAT = 'room', ROOM = { roster: 0, settings: 0, tasks: 0, announcements: 0 }
// A row as chat.message_row gives it.
const row = (seq: number, ev: number, extra: Record<string, unknown> = {}) => ({
  ev, id: `m-${seq}`, seq, chat_id: CHAT, content: `message ${seq}`, via_app: null, edited_at: null, reactions: [],
  created_at: `2026-12-15T10:00:${String(seq).padStart(2, '0')}+00:00`, deleted_at: null, deliveries: [], is_whisper: false, annotations: null,
  to_user_ids: ['*'], via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null, retracted_at: null, file_metadata: null, send_group_id: null, sent_by_agent: false, is_thread_root: false,
  sender_user_id: PEER, thread_root_id: null, delivery_blocks: [], send_group_size: null, reply_to_content: null, via_webhook_name: null,
  client_message_id: null, reply_to_message_id: null, reply_to_sender_user_id: null, forwarded_from_message_id: null, ...extra,
})
const whisper = (seq: number, ev: number, from = PEER, to = ME) => row(seq, ev, { is_whisper: true, sender_user_id: from, to_user_ids: [to] })

let me = '', stops: Array<() => void> = []
let emit: (topic: string, event: string, payload: unknown) => void
let published: ReturnType<typeof vi.fn<Parameters<typeof publishMessageWindows>[1]>>
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const shown = () => messageWindow(me, CHAT)!.map(message => message.seq)
/** The ingest a `hidden` event carrying `seq` started, awaited to its end. */
const hiddenIngested = async (seq: number) => {
  const calls = vi.mocked(ingestMessages).mock
  const at = () => calls.calls.findIndex(([account, input]) =>
    account === me && typeof input === 'object' && input.channel?.chatId === CHAT && input.channel.hidden === seq)
  await vi.waitFor(() => expect(at()).toBeGreaterThanOrEqual(0))
  await calls.results[at()]!.value
}
const range = async () => (await readMessageCoverage(me, CHAT)).ranges.map(({ fromSeq, toSeq, ev }) => [fromSeq, toSeq, ev])

/** The conversation open at 1..7 as of ev 7 (3 is a whisper between others: no row), its line on its channel and my own channel's copies both attached. */
beforeEach(async () => {
  vi.mocked(ingestMessages).mockClear()
  vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  me = ME
  initializeMessages(me)
  const listening = new Set<{ topic: string; event: string; onEvent: (payload: unknown, event: string) => void }>()
  const listen = ((topic: string, event: string, onEvent: (payload: unknown, event: string) => void) => {
    const one = { topic, event, onEvent }
    listening.add(one)
    return () => { listening.delete(one) }
  }) as Connection['listen']
  emit = (topic, event, payload) => { for (const one of listening) if (one.topic === topic && (one.event === '*' || one.event === event)) one.onEvent(payload, event) }
  const at: Connection = { listen, stands: () => true, onSettled: () => () => undefined, link: { breaks: () => 0, onLook: () => () => undefined }, clock: createClock(() => true) }
  const { messageFromChannelRow } = await import('../../../../apps/desktop/src/lib/channelMessageRow')
  const open = async () => {
    await ingestMessages(me, { writes: [{ type: 'chatAccess', access: { chatId: CHAT, viewV: 0 } },
      ...[1, 2, 4, 5, 6, 7].map(seq => ({ type: 'put' as const, message: messageFromChannelRow(row(seq, seq), me).message! }))],
    ranges: [{ chatId: CHAT, threadRootId: null, fromSeq: 1, toSeq: 7, ev: 7 }] })
    return { ev: 7, latestSeq: 7, viewV: 0, room: ROOM, reads: {} }
  }
  let current = false
  stops = [
    attachChatLine({ userId: me, chatId: CHAT, open, failed: (error) => { throw error }, current: () => { current = true },
      noteCommittedMessages: () => undefined, setMemberReadSeqs: () => undefined, readMemberReadSeqs: () => ({}) }, at),
    attachMyCopies(me, listen, copies => ingestMessages(me, { writes: copies })),
  ]
  await vi.waitFor(() => expect(current).toBe(true))
  published = vi.fn<Parameters<typeof publishMessageWindows>[1]>()
  publishMessageWindows(me, published)
  expect(shown()).toEqual([1, 2, 4, 5, 6, 7])
})
afterEach(async () => { for (const stop of stops) stop(); await retireClosedMessageAccount(me); vi.unstubAllGlobals() })

const hidden = (ev: number, seq: number) => emit(`chat:${CHAT}`, 'hidden', { ev, seq })
const copy = (event: 'call' | 'sent', message: ReturnType<typeof row>) => emit(`user:${me}`, event, { chat_id: CHAT, ev: message.ev, row: message })

it('a whisper to me whose copy comes first is shown when its hidden event lands', async () => {
  copy('call', whisper(8, 8))
  await settle()
  hidden(8, 8)
  await vi.waitFor(async () => {
    expect(shown()).toEqual([1, 2, 4, 5, 6, 7, 8])
    expect(await range()).toEqual([[1, 8, 8]])
  })
})

it('a whisper to me whose hidden event comes first is shown when its copy lands', async () => {
  hidden(8, 8)
  await vi.waitFor(async () => expect(await range()).toEqual([[1, 8, 8]]))
  copy('call', whisper(8, 8))
  await vi.waitFor(() => expect(shown()).toEqual([1, 2, 4, 5, 6, 7, 8]))
})

it('a whisper between others reaches the covered tail with no row and publishes nothing', async () => {
  hidden(8, 8)
  await hiddenIngested(8)
  expect(await range()).toEqual([[1, 8, 8]])
  expect(shown()).toEqual([1, 2, 4, 5, 6, 7])
  expect(published).not.toHaveBeenCalled()
})

it('a whisper I sent from another device is covered by its hidden event', async () => {
  copy('sent', whisper(8, 8, ME, PEER))
  hidden(8, 8)
  await vi.waitFor(async () => {
    expect(shown()).toEqual([1, 2, 4, 5, 6, 7, 8])
    expect(await range()).toEqual([[1, 8, 8]])
  })
})

it('a change of an older whisper moves the number only', async () => {
  hidden(8, 3)
  await hiddenIngested(3)
  expect(await range()).toEqual([[1, 7, 8]])
  expect(published).not.toHaveBeenCalled()
})

it('ordinary messages after a whisper go on from it', async () => {
  copy('call', whisper(8, 8))
  hidden(8, 8)
  emit(`chat:${CHAT}`, 'message', { ev: 9, row: row(9, 9) })
  await vi.waitFor(async () => {
    expect(shown()).toEqual([1, 2, 4, 5, 6, 7, 8, 9])
    expect(await range()).toEqual([[1, 9, 9]])
  })
})

it('changes of several whispers I hold, landed together, are read again side by side, one read each', async () => {
  const { chatDb } = await import('../../../../apps/desktop/src/lib/supabase') as unknown as { chatDb: Record<string, unknown> }
  let inFlight = 0, maxInFlight = 0
  const asked: number[] = []
  chatDb.rpc = vi.fn(async (name: string, args: { p_from_seq: number }) => {
    expect(name).toBe('changed_in')
    asked.push(args.p_from_seq)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise(resolve => setTimeout(resolve, 20))
    inFlight -= 1
    return { data: [], error: null }
  })
  try {
    hidden(8, 2); hidden(9, 4); hidden(10, 5)
    await vi.waitFor(() => expect(asked).toHaveLength(3))
    await hiddenIngested(5)
    expect(asked.toSorted((a, b) => a - b)).toEqual([2, 4, 5])
    expect(maxInFlight).toBe(3)
  } finally { delete chatDb.rpc }
})
