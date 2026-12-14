// @vitest-environment jsdom
//
// @@@doubted - cold review 6325054200: the open topic's last message was lost on its own channel and on its group's head
// channel; the next head was another message of the group (1 → 3), and nothing more came for the topic. The gap reread
// the topic list and left the open line behind (no events_since in 120 s). The gap now reads the open topic once.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { createNode, createReactHarness, renderWithAppProviders } from '../../support/testHarness'
import { chatWindowStub } from '../../support/chatWindowStub'

vi.mock('../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
// An observer: the group lists the topic, and the account's own list holds no seat in it.
vi.mock('../../../apps/desktop/src/lib/topics', () => ({ topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

const { attachConversationChannel, readConversationEvent } = await import('../../../apps/desktop/src/lib/conversationChannel')
const { createClock } = await import('../../../apps/desktop/src/lib/connection/clock')
const { createCellTable } = await import('../../../apps/desktop/src/lib/sync/cells')
const { readHeadEvent } = await import('../../../apps/desktop/src/lib/sync/listEvents')
const { announceTopicLineChange } = await import('../../../apps/desktop/src/lib/topicLineChanges')
const { useTopicSurface } = await import('../../../apps/desktop/src/hooks/useTopicSurface')

const ME = 'observer', GROUP = 'group-1', TOPIC = 'topic-1', OTHER = 'group-2'
type Ports = Parameters<typeof attachConversationChannel>[3]

const row = (seq: number, chatId: string) => ({
  id: `m-${chatId}-${seq}`, seq, chat_id: chatId, content: `message ${seq}`, via_app: null, edited_at: null, reactions: [],
  created_at: '2026-12-14T05:00:00+00:00', deleted_at: null, deliveries: [], is_whisper: false, annotations: null, to_user_ids: ['*'],
  via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null, retracted_at: null, file_metadata: null,
  send_group_id: null, sent_by_agent: false, is_thread_root: false, sender_user_id: 'mate', thread_root_id: null, delivery_blocks: [],
  send_group_size: null, reply_to_content: null, via_webhook_name: null, client_message_id: null, reply_to_message_id: null,
  reply_to_sender_user_id: null, forwarded_from_message_id: null,
})
/** A message of the topic as its channel, and events_since, carry it. */
const topicEvent = (seq: number, ev: number) => readConversationEvent(TOPIC, 'message', { ev, id: `rt-${ev}`, row: { ...row(seq, TOPIC), ev } }, ME)
/** A head event of a group, as `chat:<group>:head` carries it: a message in the group itself (no topic). */
const head = (group: string, headSeq: number) => readHeadEvent(group, 'head', {
  chat_id: group, topic_id: null, seq: headSeq, message_id: `m-${group}-${headSeq}`, sender_user_id: 'mate', head_seq: headSeq, calls: [],
  preview: { id: `m-${group}-${headSeq}`, seq: headSeq, created_at: '2026-12-14T05:00:00Z', preview: 'hi', content_type: 'text', sender_user_id: 'mate' },
}, ME).changes

/** The open topic's own channel, standing, its first message landed (ev 1); its second (ev 2) is held back. */
function openTopic() {
  const listening = new Set<(state: 'stood' | 'fell') => void>()
  const landed: number[] = []
  const ports = {
    open: vi.fn(async () => ({ ev: 1, latestSeq: 1, room: { roster: 1, settings: 1, tasks: 1, announcements: 0 } })),
    land: vi.fn(async (span: Parameters<Ports['land']>[0]) => { landed.push(...span.events.map(event => event.ev)) }),
    eventsSince: vi.fn(async (ev: number) => ({ events: ev < 2 ? [topicEvent(2, 2)] : [], truncated: false })),
    read: vi.fn(), room: vi.fn(), failed: vi.fn(), current: vi.fn(),
  }
  const { stop } = attachConversationChannel(TOPIC, ME, {
    listen: ((_topic: string, _event: string, _on: unknown, onState?: (state: 'stood' | 'fell') => void) => {
      if (onState) listening.add(onState)
      return () => { if (onState) listening.delete(onState) }
    }) as never,
    stands: () => true, onSettled: () => () => undefined,
    link: { breaks: () => 0, onLook: () => () => undefined }, clock: createClock(() => true),
  }, ports as unknown as Ports)
  for (const onState of listening) onState('stood')
  return { ports, landed, stop }
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

it('a gap in the group\'s head channel reads the open topic once, and its lost last message lands', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const topic = openTopic()
  await vi.advanceTimersByTimeAsync(0)
  expect(topic.landed).toEqual([])
  expect(topic.ports.eventsSince).not.toHaveBeenCalled()

  const chat: Pick<ChatItem, 'id' | 'kind' | 'source_chat_id'> = { id: TOPIC, kind: 'topic', source_chat_id: GROUP }
  const Probe = () => { useTopicSurface({ chat, messages: [], onCreateFailed: vi.fn() }); return null }
  await renderWithAppProviders(harness, createNode(Probe, {}), { auth: { id: ME }, chat: chatWindowStub(ME) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })

  // The account list's cells, as accountList wires them: a gap says the group's topic list is to be read again.
  const table = createCellTable(ME, group => announceTopicLineChange(ME, group, { kind: 'all' }))
  table.write([{ kind: 'stood', channel: `chat:${GROUP}:head` }, { kind: 'stood', channel: `chat:${OTHER}:head` }])
  table.write([...head(GROUP, 1), ...head(OTHER, 1)])
  table.write(head(OTHER, 3)) // another group's gap: not this topic's
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(topic.ports.eventsSince).not.toHaveBeenCalled()

  // The topic's message 2 was head 2, lost here too; the next head is an unrelated message of the group.
  table.write(head(GROUP, 3))
  table.write(head(GROUP, 5)) // the same gap said again before its read went
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
  expect(topic.ports.eventsSince.mock.calls).toEqual([[1]])
  expect(topic.landed).toEqual([2])
  topic.stop()
})
