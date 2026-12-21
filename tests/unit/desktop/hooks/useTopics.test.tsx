// @vitest-environment jsdom
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import { announceTopicLineChange, type TopicLineChange } from '@/lib/topicLineChanges'
import type { Reading } from '@/lib/replica'
import type { topicService } from '@/lib/topics'
import { topicsBySourceMessage, useTopicsOfChat } from '@/hooks/useTopics'

const io = vi.hoisted(() => {
  const state: { listing: TopicSummary[] | undefined } = { listing: undefined }
  const set = vi.fn((update: (previous: TopicSummary[] | undefined) => TopicSummary[] | undefined) => {
    state.listing = update(state.listing)
  })
  return {
    state, set, whole: { read: null as null | ((owner: string, source: string) => Promise<TopicSummary[]>) },
    list: vi.fn<typeof topicService.listTopicsOfChat>(),
    store: vi.fn().mockResolvedValue(undefined),
    read: vi.fn<(_replica: unknown, args: [string] | null) => Reading<TopicSummary[]>>(),
    refresh: vi.fn<(source: string) => Promise<void>>(),
    fetching: vi.fn<(source: string) => boolean>(),
  }
})

vi.mock('@/lib/topics', () => ({ topicService: { listTopicsOfChat: io.list } }))
vi.mock('@/lib/messageIngest', () => ({ ingestMessages: io.store }))
vi.mock('@/lib/replica', () => ({
  replica: (definition: { read: NonNullable<typeof io.whole.read>; watch: unknown }) => {
    io.whole.read = definition.read
    return { watch: definition.watch, at: () => ({ set: io.set }), refresh: io.refresh, isFetching: io.fetching }
  },
  useReplica(model: { watch: { start: (owner: string, source: string) => () => void } }, args: [string] | null) {
    const source = args?.[0]
    useEffect(() => source ? model.watch.start('account', source) : undefined, [model, source])
    return io.read(model, args)
  },
}))

function topic(id: string, name: string): TopicSummary {
  return {
    chat_id: id, name, source_message_id: 'seed-message', creator_user_id: null,
    last_message_at: null, message_count: 0, participant_count: 1, is_participant: true,
  }
}

let root: Root | undefined
let latest: ReturnType<typeof useTopicsOfChat> | undefined

function Harness({ source }: { source: string | null }) {
  latest = useTopicsOfChat(source)
  return null
}

function current() {
  if (!latest) throw new Error('topic list hook did not render')
  return latest
}

async function render(source: string | null) {
  root ??= createRoot(document.createElement('div'))
  await act(async () => { root?.render(<Harness source={source} />) })
}

async function publish(group: string, change: TopicLineChange, viewer = 'account') {
  await act(async () => { announceTopicLineChange(viewer, group, change) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.state.listing = [topic('t', 'Old')]
  io.read.mockReturnValue({ state: 'unknown' })
  io.refresh.mockResolvedValue()
  io.fetching.mockReturnValue(false)
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  latest = undefined
  vi.unstubAllGlobals()
})

describe('useTopicsOfChat', () => {
  it('reports loading separately from a stale list and keeps source-message grouping', async () => {
    await render('source')
    expect(current()).toMatchObject({ loading: true, topics: null, bySourceMessageId: null, error: null })

    const rows = [topic('first', 'First'), topic('second', 'Second')]
    io.read.mockReturnValue({ state: 'value', value: rows, stale: true, error: new Error('refresh refused') })
    await render('source')
    expect(current()).toMatchObject({ loading: false, topics: rows, error: 'refresh refused' })
    expect(current().bySourceMessageId?.get('seed-message')).toEqual(rows)

    await render(null)
    expect(io.read.mock.lastCall?.[1]).toBeNull()
    await publish('source', { kind: 'all' })
    expect(io.refresh).not.toHaveBeenCalled()
  })

  it('applies only the newest row read for a topic and drops in-flight reads when switching lines', async () => {
    const first = Promise.withResolvers<TopicSummary[]>()
    const second = Promise.withResolvers<TopicSummary[]>()
    const abandoned = Promise.withResolvers<TopicSummary[]>()
    io.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(abandoned.promise)
    await render('source')
    await publish('source', { kind: 'row', topicId: 't' })
    await publish('source', { kind: 'row', topicId: 't' })

    const updated = topic('t', 'Latest')
    await act(async () => { second.resolve([updated]) })
    await act(async () => { first.resolve([topic('t', 'Stale')]) })
    expect(io.state.listing).toEqual([updated])
    expect(io.set).toHaveBeenCalledTimes(1)
    expect(io.store).toHaveBeenCalledTimes(1)

    await publish('source', { kind: 'row', topicId: 't' })
    await render('different-source')
    await act(async () => { abandoned.resolve([]) })
    expect(io.state.listing).toEqual([updated])
    expect(io.set).toHaveBeenCalledTimes(1)
    expect(io.store).toHaveBeenCalledTimes(1)
  })

  // @@@watcher-topics: a topic's own read tells the message store what it answered; a failed read tells it nothing.
  it('a topic read answered without the topic tells the store it is gone; a failed read writes nothing', async () => {
    await render('g')
    io.list.mockResolvedValueOnce([])
    await publish('g', { kind: 'row', topicId: 't' })
    expect(io.store).toHaveBeenCalledExactlyOnceWith('account', { writes: [{ type: 'topicList', sourceChatId: 'g', topics: [], asked: 't' }] })
    expect(io.state.listing).toEqual([])
    io.store.mockClear()
    io.list.mockRejectedValueOnce(new Error('list_topics_of_chat answered without rows'))
    await publish('g', { kind: 'row', topicId: 'u' })
    expect(io.store).not.toHaveBeenCalled()
  })

  it('a whole read asked before another one says nothing of which topics are gone, however late it answers', async () => {
    const older = Promise.withResolvers<TopicSummary[]>()
    io.list.mockReturnValueOnce(older.promise).mockResolvedValueOnce([topic('t', 'Old'), topic('made', 'Made since')])
    const first = io.whole.read!('account', 'g')
    await io.whole.read!('account', 'g')
    older.resolve([topic('t', 'Old')])
    await first
    expect(io.store).toHaveBeenCalledExactlyOnceWith('account', { writes: [{ type: 'topicList', sourceChatId: 'g', topics: ['t', 'made'], asked: null }] })
  })

  it('refreshes the whole source when its read is in flight or a topic refresh fails', async () => {
    io.fetching.mockReturnValue(true)
    await render('source')
    await publish('other', { kind: 'all' })
    await publish('source', { kind: 'all' }, 'another-account')
    await publish('source', { kind: 'row', topicId: 't' })
    expect(io.list).not.toHaveBeenCalled()
    expect(io.refresh).toHaveBeenCalledExactlyOnceWith('source')

    io.fetching.mockReturnValue(false)
    io.list.mockRejectedValueOnce(new Error('topic unavailable'))
    await publish('source', { kind: 'row', topicId: 't' })
    expect(io.list).toHaveBeenCalledExactlyOnceWith('source', 't')
    expect(io.refresh.mock.calls).toEqual([['source'], ['source']])
  })

  it('counts each new message once and reorders an existing topic by its updated activity', async () => {
    const lead = { ...topic('lead', 'Lead'), last_message_at: '2026-01-01T01:00:00.000Z' }
    const updatedAt = '2026-01-01T02:00:00.000Z'
    io.state.listing = [lead, topic('t', 'Old')]
    await render('source')
    const message = { kind: 'message', topicId: 't', messageId: 'one', createdAt: updatedAt } satisfies TopicLineChange
    await publish('source', message)
    await publish('source', message)
    await publish('source', { ...message, topicId: 'missing', messageId: 'two' })
    await publish('source', { ...message, messageId: 'three', createdAt: '' })

    expect(io.state.listing).toEqual([{ ...topic('t', 'Old'), message_count: 2, last_message_at: updatedAt }, lead])
    expect(io.list).not.toHaveBeenCalled()
    expect(io.refresh).not.toHaveBeenCalled()
  })

  it('refreshes the whole source after the head channel reports a gap', async () => {
    await render('source')
    await publish('source', { kind: 'all' })
    expect(io.refresh).toHaveBeenCalledExactlyOnceWith('source')
    expect(io.list).not.toHaveBeenCalled()
  })
})

it('hangs each topic under the message it grew from; a topic opened without a source hangs under none', () => {
  const sourceless = { ...topic('sourceless', 'Release notes'), source_message_id: null }
  const index = topicsBySourceMessage([topic('a', 'A'), sourceless, topic('b', 'B')])
  expect([...index.keys()]).toEqual(['seed-message'])
  expect(index.get('seed-message')?.map(row => row.chat_id)).toEqual(['a', 'b'])
})
