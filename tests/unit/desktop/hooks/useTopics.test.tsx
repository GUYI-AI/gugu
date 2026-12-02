// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TopicSummary } from '@gugu/core/shared/types/chat'
import type { AccountRevisionListener } from '@/lib/accountRevisionCoordinator'
import type { AccountRevisionOperation } from '@/lib/accountRevisionOperations'
import type { Reading } from '@/lib/replica'
import type { topicService } from '@/lib/topics'
import { useTopicsOfChat } from '@/hooks/useTopics'

const io = vi.hoisted(() => {
  const state: {
    listing: TopicSummary[] | undefined
    listener?: AccountRevisionListener
  } = { listing: undefined }
  const set = vi.fn((update: (previous: TopicSummary[] | undefined) => TopicSummary[] | undefined) => {
    state.listing = update(state.listing)
  })
  return {
    state, set,
    list: vi.fn<typeof topicService.listTopicsOfChat>(),
    store: vi.fn().mockResolvedValue(undefined),
    read: vi.fn<(_replica: unknown, args: [string] | null) => Reading<TopicSummary[]>>(),
    refresh: vi.fn<(source: string) => Promise<void>>(),
    fetching: vi.fn<(source: string) => boolean>(),
    unsubscribe: vi.fn(),
  }
})

vi.mock('@/lib/topics', () => ({ topicService: { listTopicsOfChat: io.list } }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'account' } }) }))
vi.mock('@/lib/imRepository', () => ({ openImRepositoryNow: () => null }))
vi.mock('@/lib/messageIngest', () => ({ ingestMessages: io.store }))
vi.mock('@/lib/replica', () => ({
  replica: () => ({ at: () => ({ set: io.set }), refresh: io.refresh, isFetching: io.fetching }),
  useReplica: io.read,
}))

const subscribe = vi.fn<NonNullable<Parameters<typeof useTopicsOfChat>[1]>>((_event, listener) => {
  io.state.listener = listener
  return io.unsubscribe
})

function topic(id: string, name: string): TopicSummary {
  return {
    chat_id: id, name, source_message_id: 'seed-message', creator_user_id: null,
    last_message_at: null, message_count: 0, participant_count: 1, is_participant: true,
  }
}

function operation(source: string, entity?: string): AccountRevisionOperation {
  return { revision: '1', event: 'chat_changed', payload: { chat_id: source, ...(entity ? { entity_id: entity } : {}) } }
}

let root: Root | undefined
let latest: ReturnType<typeof useTopicsOfChat> | undefined

function Harness({ source }: { source: string | null }) {
  latest = useTopicsOfChat(source, subscribe)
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

async function publish(...operations: AccountRevisionOperation[]) {
  const listener = io.state.listener
  if (!listener) throw new Error('topic revision listener did not attach')
  await act(async () => { await listener(operations) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.state.listing = [topic('t', 'Old')]
  io.state.listener = undefined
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
    expect(io.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('applies only the newest revision read for a topic and drops in-flight reads when switching lines', async () => {
    const first = Promise.withResolvers<TopicSummary[]>()
    const second = Promise.withResolvers<TopicSummary[]>()
    const abandoned = Promise.withResolvers<TopicSummary[]>()
    io.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(abandoned.promise)
    await render('source')
    await publish(operation('source', 't'))
    await publish(operation('source', 't'))

    const updated = topic('t', 'Latest')
    await act(async () => { second.resolve([updated]) })
    await act(async () => { first.resolve([topic('t', 'Stale')]) })
    expect(io.state.listing).toEqual([updated])
    expect(io.set).toHaveBeenCalledTimes(1)
    expect(io.store).toHaveBeenCalledTimes(1)

    await publish(operation('source', 't'))
    await render('different-source')
    await act(async () => { abandoned.resolve([]) })
    expect(io.state.listing).toEqual([updated])
    expect(io.set).toHaveBeenCalledTimes(1)
    expect(io.store).toHaveBeenCalledTimes(1)
  })

  it('refreshes the whole source when its read is in flight or a topic refresh fails', async () => {
    io.fetching.mockReturnValue(true)
    await render('source')
    await publish(operation('other', 't'), operation('source'), operation('source', 't'))
    expect(io.list).not.toHaveBeenCalled()
    expect(io.refresh).toHaveBeenCalledExactlyOnceWith('source')

    io.fetching.mockReturnValue(false)
    io.list.mockRejectedValueOnce(new Error('topic unavailable'))
    await publish(operation('source', 't'))
    expect(io.list).toHaveBeenCalledExactlyOnceWith('source', 't')
    expect(io.refresh.mock.calls).toEqual([['source'], ['source']])
  })
})
