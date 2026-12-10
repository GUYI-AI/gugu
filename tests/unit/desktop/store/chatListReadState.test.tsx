// @vitest-environment jsdom
// "The list was read" follows the whole list being held and published, whoever read it. The session page gets its
// conversations only while that holds (ChatSummariesHost), so a state left behind by one failed read draws a blank page.
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { act, useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountImRepository } from '@/lib/imRepository'
import { createReactHarness } from '../../../support/testHarness'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'

const ME = 'u-me'
const server = vi.hoisted(() => ({ down: false }))
const seats = ['g-1', 'g-2'].map(chat_id => ({ chat_id, user_id: 'u-me', last_read_seq: 0, version: 1, notification_level: 'all', is_pinned: false }))
const lines = seats.map(membership => ({
  chat: { id: membership.chat_id, public_id: null, kind: 'group', status: 'active', name: membership.chat_id, avatar_url: null,
    created_at: '2026-10-29T00:00:00Z', next_message_seq: 1, pinned_message_id: null },
  membership, latest_seq: 0, head_seq: 0, first_unread: null, calls: 0, first_call: null,
}))

vi.mock('@/lib/supabase', () => {
  const rpc = (name: string, args: { p_chat_ids?: readonly string[] }) => ({
    abortSignal: async () => {
      // The whole list does not answer; a read of one conversation does.
      if (server.down && !args.p_chat_ids) return { data: null, error: { message: 'TimeoutError: REST request timed out after 30000 ms' } }
      return { error: null, data: name === 'my_list' ? { ...myListAnswer(lines, args.p_chat_ids, seats, ME), revision: '7' }
        : listRostersAnswer(seats, args.p_chat_ids, ME, () => true) }
    },
  })
  return { chatDb: { rpc }, identityDb: { rpc } }
})
vi.mock('@/lib/realtimeChannel', async (original) => ({ ...await original<typeof import('@/lib/realtimeChannel')>(), subscribePrivateTopic: () => ({}), unsubscribePrivateTopic: () => undefined }))
vi.mock('@/lib/messageIngest', () => ({ ingestMessages: async () => undefined, initializeMessages: () => undefined, retireClosedMessageAccount: async () => undefined }))

const { createMemoryLocalSyncDb } = await import('@/lib/localSyncDb')
const { openImRepository } = await import('@/lib/imRepository')
const { createChatListProjectionLedger, useChatProjectionBinding } = await import('@/store/chatListProjection')
const { useChatListRefresh } = await import('@/store/chatListRefresh')
const { createChatList } = await import('@/store/chatListState')
const { noteRequest, noteReturn } = await import('@/lib/connection/connectionOwner')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  resetConnectionOwner()
  noteRequest('answered')
  harness = createReactHarness()
  server.down = false
})
afterEach(() => { harness.cleanup(); vi.useRealTimers() })

async function mount() {
  const repository: AccountImRepository = await openImRepository(ME, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  const repositoryRef = { current: repository as AccountImRepository | null }
  const list = createChatList(repositoryRef)
  const deps = {
    ledger: createChatListProjectionLedger(), repositoryRef, getRepository: async () => repository, chatsRef: list.ref,
    activeChatIdRef: { current: null }, requestSeqRef: { current: 0 }, notifications: { chatMessages: false, sound: false },
    canAcknowledge: () => true, visibleSeqOf: () => 0, list: list.writer, onActiveRevoked: () => {},
  }
  const shown = { load: 'unread' as string, projection: null as unknown as ReturnType<typeof useChatProjectionBinding>, loadChats: null as unknown as ReturnType<typeof useChatListRefresh> }
  function Store() {
    const [load, setChatsLoad] = useState<'unread' | 'idle' | 'loading' | 'failed'>('unread')
    const stable = useRef(deps).current
    shown.load = load
    shown.projection = useChatProjectionBinding({ ...stable, setChatsLoad })
    shown.loadChats = useChatListRefresh(ME, shown.projection, stable.chatsRef, stable.requestSeqRef, setChatsLoad, null)
    return null
  }
  await harness.render(<Store />)
  return { shown, ids: () => list.ref.current.map(row => row.id).sort() }
}

type Store = Awaited<ReturnType<typeof mount>>['shown']
// Every way the whole list arrives without the first read's caller.
it.each<[string, (shown: Store) => Promise<unknown>]>([
  ['the account catching up', async (shown) => {
    await vi.advanceTimersByTimeAsync(1_000) // the failed read's clock
    await shown.projection.readWhole(ME, new AbortController().signal, false)
  }],
  ['the failed read\'s own retry', async (shown) => {
    shown.projection.attach(ME, () => () => undefined)
    await vi.advanceTimersByTimeAsync(1_000)
  }],
  ['the app coming back', async (shown) => {
    shown.projection.attach(ME, () => () => undefined)
    noteReturn()
  }],
])('counts the list as read once it is published by %s, after the first read failed', async (_by, arrive) => {
  const { shown, ids } = await mount()
  server.down = true
  await act(() => shown.loadChats())
  expect([shown.load, ids()]).toEqual(['failed', []])

  server.down = false
  await act(async () => { await arrive(shown) })
  await vi.waitFor(() => expect(ids()).toEqual(['g-1', 'g-2']))
  await act(async () => {})
  expect(shown.load).toBe('idle')
})

it('does not count one conversation read alone as the list', async () => {
  const { shown, ids } = await mount()
  server.down = true
  await act(() => shown.loadChats())
  await act(() => shown.projection.readRows(ME, ['g-1']))
  expect([shown.load, ids()]).toEqual(['failed', ['g-1']])
})
