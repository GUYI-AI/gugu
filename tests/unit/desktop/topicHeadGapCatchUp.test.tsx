// @vitest-environment jsdom
//
// @@@head-gaps - cold reviews 6325054200 and 6325226560: an open topic's last message lost on its own channel and on its
// group's head channel is told by nothing but the gap that follows (the next head, another message of the group). The
// topic owes one read when its group's last gap is newer than its last read sent: a gap that came before its group was
// known, or while a read was out and its channel did not stand, is not lost.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { createNode, createReactHarness, renderWithAppProviders } from '../../support/testHarness'

// The topic's own row, read under my RLS as one of its group's members without a seat in it (readableTopic).
const topicRow = vi.hoisted(() => ({ answer: null as null | Promise<{ data: unknown; error: null | { message: string } }> }))
vi.mock('../../../apps/desktop/src/lib/supabase', async (original) => {
  const query = { select: () => query, eq: () => query, abortSignal: () => query, maybeSingle: () => topicRow.answer! }
  return { ...await original<object>(), chatDb: { from: () => query } }
})

// The group's topic list (the surface reads it); this observer has no seat in the topic.
vi.mock('../../../apps/desktop/src/lib/topics', () => ({ topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

const channel = await import('../../../apps/desktop/src/lib/conversationChannel')
const { attachConversationChannel, readConversationEvent } = channel
const { createClock } = await import('../../../apps/desktop/src/lib/connection/clock')
const { createCellTable } = await import('../../../apps/desktop/src/lib/sync/cells')
const { readHeadEvent } = await import('../../../apps/desktop/src/lib/sync/listEvents')
const { announceTopicLineChange } = await import('../../../apps/desktop/src/lib/topicLineChanges')
const { useChatLine } = await import('../../../apps/desktop/src/store/useChatConversation')
const { useTopicSurface } = await import('../../../apps/desktop/src/hooks/useTopicSurface')
const { readableTopic } = await import('../../../apps/desktop/src/lib/readableTopic')
const { useLinkNavigation } = await import('../../../apps/desktop/src/hooks/useLinkNavigation')
const { openLinkTarget } = await import('../../../apps/desktop/src/lib/guguLinks')

const ME = 'observer', GROUP = 'group-1', OTHER = 'group-2'
let n = 0
type Ports = Parameters<typeof attachConversationChannel>[3]

const row = (seq: number, chatId: string) => ({
  id: `m-${chatId}-${seq}`, seq, chat_id: chatId, content: `message ${seq}`, via_app: null, edited_at: null, reactions: [],
  created_at: '2026-12-14T05:00:00+00:00', deleted_at: null, deliveries: [], is_whisper: false, annotations: null, to_user_ids: ['*'],
  via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null, retracted_at: null, file_metadata: null,
  send_group_id: null, sent_by_agent: false, is_thread_root: false, sender_user_id: 'mate', thread_root_id: null, delivery_blocks: [],
  send_group_size: null, reply_to_content: null, via_webhook_name: null, client_message_id: null, reply_to_message_id: null,
  reply_to_sender_user_id: null, forwarded_from_message_id: null,
})
/** A head event of a group, as `chat:<group>:head` carries it: a message in the group itself. */
const head = (group: string, headSeq: number) => readHeadEvent(group, 'head', {
  chat_id: group, topic_id: null, seq: headSeq, message_id: `m-${group}-${headSeq}`, sender_user_id: 'mate', head_seq: headSeq, calls: [],
  preview: { id: `m-${group}-${headSeq}`, seq: headSeq, created_at: '2026-12-14T05:00:00Z', preview: 'hi', content_type: 'text', sender_user_id: 'mate' },
}, ME).changes

/** The account list's cells, wired as accountList wires them: a gap is counted, and the group's topic list read again. */
function cells() {
  const table = createCellTable(ME, group => { ('noteHeadGap' in channel ? channel.noteHeadGap : () => undefined)(ME, group); announceTopicLineChange(ME, group, { kind: 'all' }) })
  table.write([{ kind: 'stood', channel: `chat:${GROUP}:head` }, { kind: 'stood', channel: `chat:${OTHER}:head` }])
  table.write([...head(GROUP, 1), ...head(OTHER, 1)])
  return table
}

/**
 * The topic's channel: its open answers event 1; its message 2 (event 2) is lost on it and comes only by events_since.
 * `open`: when the open answers; `stands`: whether its socket stands.
 */
function openTopic(topic: string, { open = Promise.resolve(), stands = true } = {}) {
  const landed: number[] = []
  const ports = {
    open: vi.fn(async () => { await open; return { ev: 1, latestSeq: 1, room: { roster: 1, settings: 1, tasks: 1, announcements: 0 } } }),
    land: vi.fn(async (span: Parameters<Ports['land']>[0]) => { landed.push(...span.events.map(event => event.ev)) }),
    eventsSince: vi.fn(async (ev: number) => ({ events: ev < 2 ? [readConversationEvent(topic, 'message', { ev: 2, id: 'rt-2', row: { ...row(2, topic), ev: 2 } }, ME)] : [], truncated: false })),
    read: vi.fn(), room: vi.fn(), failed: vi.fn(), current: vi.fn(),
    // As chat.tsx looks it up when it attaches the line: my list holds no row of it; a read of the topic already held.
    group: () => readableTopic.peekValue(topic)?.source_chat_id ?? null,
  }
  const states = new Set<(state: 'stood' | 'fell') => void>()
  const { stop } = attachConversationChannel(topic, ME, {
    listen: ((_t: string, _e: string, _on: unknown, onState?: (state: 'stood' | 'fell') => void) => {
      if (onState) states.add(onState)
      return () => { if (onState) states.delete(onState) }
    }) as never,
    stands: () => stands, onSettled: () => () => undefined,
    link: { breaks: () => 0, onLook: () => () => undefined }, clock: createClock(() => true),
  }, ports as unknown as Ports)
  if (stands) for (const onState of states) onState('stood')
  return { ports, landed, stop }
}

/** The open line as ChatAreaPanel shows it: a topic not in my list is read by its id (readableTopic), with its topic surface. */
async function showLine(topic: string, { as = topic } = {}) {
  const snapshot = { messageWindow: { messages: [], hasOlder: false, loading: null }, openSettled: true, loading: false, memberReadSeqs: {},
    activeThreadRootId: null, threadMessages: [], loadingThread: false }
  const access = { read: () => snapshot, subscribe: () => () => undefined, setFollowingTail: () => undefined, actions: () => ({}), errorOf: () => null } as never
  const group = { id: GROUP, kind: 'group' } as ChatItem
  const Line = () => {
    const { activeChat } = useChatLine(as, access, [group])
    useTopicSurface({ chat: activeChat, messages: [], onCreateFailed: vi.fn() })
    return null
  }
  await renderWithAppProviders(harness, createNode(Line, {}), { auth: { id: ME } })
}
const topicAnswer = (topic: string) => ({ data: { id: topic, name: 'Plans', created_at: '2026-12-14T00:00:00Z', source_chat_id: GROUP, public_id: null,
  last_message_at: null, next_message_seq: 3, pinned_message_id: null, source_message_id: 'source' }, error: null as null })
const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

it('a gap in the group\'s head channel reads the open topic once, and its lost last message lands', async () => {
  const topic = `topic-${n++}`
  topicRow.answer = Promise.resolve(topicAnswer(topic))
  const line = openTopic(topic)
  await showLine(topic); await pass()
  const table = cells()
  table.write(head(OTHER, 3)) // another group's gap: not this topic's
  await pass()
  expect(line.ports.eventsSince).not.toHaveBeenCalled()
  table.write(head(GROUP, 3)) // head 2 was the topic's message 2, lost here too; head 3 is another message of the group
  table.write(head(GROUP, 5)) // the same gap said again before its read went
  await pass(120_000)
  expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
  expect(line.landed).toEqual([2])
  line.stop()
})

it('cold review 6325226560 P1: the group\'s only gap came before the topic\'s group was known, its open sent before it', async () => {
  const topic = `topic-${n++}`
  const known = Promise.withResolvers<{ data: unknown; error: null }>()
  topicRow.answer = known.promise
  const line = openTopic(topic)
  await showLine(topic); await pass()
  expect(line.ports.open).toHaveBeenCalledOnce()
  const table = cells()
  table.write(head(GROUP, 3))
  await pass(1_000)
  expect(line.ports.eventsSince).not.toHaveBeenCalled()
  known.resolve(topicAnswer(topic)) // the topic's row: its group is known now
  await pass(120_000)
  expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
  expect(line.landed).toEqual([2])
  line.stop()
})

it('cold review 6325226560 P2: its socket does not stand, its open is out over HTTP when the gap comes', async () => {
  const topic = `topic-${n++}`
  topicRow.answer = Promise.resolve(topicAnswer(topic))
  const open = Promise.withResolvers<void>()
  const line = openTopic(topic, { open: open.promise, stands: false })
  await showLine(topic); await pass()
  const table = cells()
  table.write(head(GROUP, 3))
  await pass()
  open.resolve() // its open answers as of event 1: sent before the gap
  await pass(120_000)
  expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
  expect(line.landed).toEqual([2])
  line.stop()
})

// Cold review 6325589057: the read of the topic was told before it was held. A line attached between the two heard nothing
// and found nothing; now the group is told once it is held, and held under the topic's own id.
it('its line is attached after the read of the topic answered and before it is held: the gap still reads once', async () => {
  const topic = `topic-${n++}`
  const known = Promise.withResolvers<{ data: unknown; error: null }>()
  topicRow.answer = known.promise
  await showLine(topic); await pass()
  let line: ReturnType<typeof openTopic> | null = null
  void known.promise.then(() => { line = openTopic(topic) }) // after the read's own continuation, before the replica holds it
  known.resolve(topicAnswer(topic))
  await pass()
  expect(line).not.toBeNull()
  topicRow.answer = new Promise(() => undefined) // the gap reads the topic again (@@@watched-topic): that read is still out
  cells().write(head(GROUP, 3))
  await pass(120_000)
  expect(line!.ports.eventsSince.mock.calls).toEqual([[1]])
  line!.stop()
})

it('its line is attached after the read of the topic is held: it looks the group up, the gap reads once', async () => {
  const topic = `topic-${n++}`
  topicRow.answer = Promise.resolve(topicAnswer(topic))
  await showLine(topic); await pass()
  const line = openTopic(topic); await pass()
  cells().write(head(GROUP, 3))
  await pass(120_000)
  expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
  line.stop()
})

it('the topic opened by its public id: its line attached after finds nothing, and the read by its id that follows tells it', async () => {
  const topic = `topic-${n++}`
  topicRow.answer = Promise.resolve(topicAnswer(topic))
  await showLine(GROUP) // signed in, the group open
  await readableTopic.reread('4242') // as a link opens it: read by its public id, then opened by its id
  const line = openTopic(topic); await pass()
  cells().write(head(GROUP, 3))
  await pass(1_000)
  expect(line.ports.eventsSince).not.toHaveBeenCalled()
  await showLine(topic); await pass(120_000) // the open line reads it by its id
  expect(line.ports.eventsSince.mock.calls).toEqual([[1]])
  line.stop()
})

// Cold review 6325770853: a read by its public id is never copied over the topic's own: its name drawn stays the newer.
it('a read by the public id starting again does not draw an older name over the topic\'s own', async () => {
  const topic = `topic-${n++}`
  const named = (name: string) => ({ ...topicAnswer(topic), data: { ...topicAnswer(topic).data, name } })
  topicRow.answer = Promise.resolve(named('Old name'))
  await showLine(topic); await pass()
  const preview = readableTopic.hold('4242') // a link to it, previewed by its public id
  await pass()
  topicRow.answer = Promise.resolve(named('New name'))
  await readableTopic.reread(topic) // renamed: the open line's own read
  expect(readableTopic.peekValue(topic)?.name).toBe('New name')
  topicRow.answer = new Promise(() => undefined)
  void readableTopic.refresh('4242') // the preview reads it again; that read is out
  await pass()
  expect(readableTopic.peekValue(topic)?.name).toBe('New name')
  preview()
})

// Cold review 6325969504: a link to its public id read the topic, group and all; its own read, by its id, then failed or
// found no row. The group the link read is its line's: the first gap reads it once, with no read of the topic again.
it.each([
  ['its own read fails (503)', { data: null, error: { message: 'Service Unavailable' } }],
  ['its own read finds no row', { data: null, error: null }],
])('opened by a link to its public id, %s: the first gap reads it once', async (_case, own) => {
  const topic = `topic-${n++}`
  let line: ReturnType<typeof openTopic> | null = null
  const Shell = () => {
    useLinkNavigation({ ownerId: ME, chats: () => [], readChat: async () => undefined, openChat: (id: string) => { line = openTopic(id) },
      openSender: vi.fn(), openFile: vi.fn(), openApp: vi.fn(), openOwnApp: vi.fn() } as never)
    return null
  }
  await renderWithAppProviders(harness, createNode(Shell, {}), { auth: { id: ME } })
  topicRow.answer = Promise.resolve(topicAnswer(topic)) // the link's read, by its public id
  await act(async () => { await openLinkTarget({ kind: 'chat', chatId: '4242' }) })
  expect(line).not.toBeNull()
  topicRow.answer = Promise.resolve(own as { data: unknown; error: null })
  await showLine(topic); await pass()
  cells().write(head(GROUP, 3))
  await pass(240_000)
  expect(line!.ports.eventsSince.mock.calls).toEqual([[1]])
  expect(line!.landed).toEqual([2])
  line!.stop()
})

// Cold review 6326119461 (a): two links opened beside each other, both done before either line attaches. Each line takes the
// group its own link read; an opening goes when its line takes it, and another account's is never taken.
describe('openings not yet attached', () => {
  const shell = async (opened: string[]) => {
    const Shell = () => {
      useLinkNavigation({ ownerId: ME, chats: () => [], readChat: async () => undefined, openChat: (id: string) => { opened.push(id) },
        openSender: vi.fn(), openFile: vi.fn(), openApp: vi.fn(), openOwnApp: vi.fn() } as never)
      return null
    }
    await renderWithAppProviders(harness, createNode(Shell, {}), { auth: { id: ME } })
  }
  const link = async (topic: string, publicId: string) => {
    topicRow.answer = Promise.resolve(topicAnswer(topic))
    await act(async () => { await openLinkTarget({ kind: 'chat', chatId: publicId, beside: true }) })
  }

  it('two links opened beside each other before either line attaches: each line reads once for the gap', async () => {
    const first = `topic-${n++}`, second = `topic-${n++}`, opened: string[] = []
    await shell(opened)
    await link(first, '5151'); await link(second, '5252')
    expect(opened).toEqual([first, second])
    const lines = opened.map(id => openTopic(id)); await pass() // their own reads by id fail: nothing else tells them
    cells().write(head(GROUP, 3))
    await pass(240_000)
    expect(lines.map(line => line.ports.eventsSince.mock.calls)).toEqual([[[1]], [[1]]])
    for (const line of lines) line.stop()
  })

  it('an opening goes when its line takes it: the same topic attached again without its link reads nothing for a gap', async () => {
    const topic = `topic-${n++}`, opened: string[] = []
    await shell(opened)
    await link(topic, '5353')
    openTopic(topic).stop()
    const again = openTopic(topic); await pass()
    cells().write(head(GROUP, 3))
    await pass(120_000)
    expect(again.ports.eventsSince).not.toHaveBeenCalled()
    again.stop()
  })

  it('another account\'s opening is not this account\'s line\'s', async () => {
    const topic = `topic-${n++}`
    channel.noteOpeningGroup?.('someone-else', topic, GROUP)
    const line = openTopic(topic); await pass()
    cells().write(head(GROUP, 3))
    await pass(120_000)
    expect(line.ports.eventsSince).not.toHaveBeenCalled()
    line.stop()
  })
})
