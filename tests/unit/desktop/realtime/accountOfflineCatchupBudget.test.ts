// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'
import type { AccountRevisionEvent, AccountRevisionOperation } from '@/lib/accountRevisionOperations'
import { readAliasChange, readContactGroupChange, readRevisionResourceKey } from '@/lib/accountRevisionOperations'
import { createAccountRevisionCoordinator, readDeviceRevision, readRenamedMembers } from '@/lib/accountRevisionCoordinator'
import { ACCOUNT_REVISION_CURSOR_KEY } from '@/lib/accountRevisionCursor'
import { createChatProjection } from '@/lib/chatProjection'
import { currentLink, noteOs, noteSocket } from '@/lib/connection/connectionOwner'
import { imSelectors, openImRepository } from '@/lib/imRepository'
import { createMemoryLocalSyncDb } from '@/lib/localSyncDb'
import { createSupabaseAccountRevisionSource } from '@/lib/supabaseAccountRevisionSource'
import { useAccountStartBeat } from '@/store/accountStartBeat'
import { resetConnectionOwner } from '../../../support/connectionOwner'
import { startEncodedRpcFixture } from '../../../support/encodedRpcFixture'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'
import { createReactHarness } from '../../../support/testHarness'

const { link } = vi.hoisted(() => ({
  link: { client: null as SupabaseClient | null, wake: null as ((payload: unknown) => void) | null },
}))
vi.mock('@/lib/supabase', () => ({
  dataClient: { schema: (schema: string) => link.client!.schema(schema) },
  chatDb: { rpc: (name: string, args: Record<string, unknown>) => link.client!.schema('chat').rpc(name, args) },
}))
vi.mock('@/lib/realtimeChannel', async original => ({
  ...await original<object>(),
  subscribePrivateUserEventBus: (_id: string, event: string, onWake: (payload: unknown) => void) => {
    if (event !== 'im_revision_advanced') throw new Error('unexpected account signal in this fixture')
    link.wake = onWake
    return {}
  },
  unsubscribePrivateUserEventBus: () => { link.wake = null },
}))
vi.mock('@/lib/messageIngest', () => ({
  initializeMessages: () => undefined, ingestMessages: async () => undefined, prefetchMessages: async () => undefined,
}))

const ME = 'offline-budget@example.test'
const PEER = 'same-synthetic-peer'
const GROUP = 'same-synthetic-group'
const AT = '2026-12-10T00:00:00Z'
const CURSOR = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)
const seats = [ME, PEER].map(user_id => ({ chat_id: GROUP, user_id, role: 'member', last_read_seq: 0, version: 1,
  notification_level: 'all', is_pinned: false, updated_at: AT, joined_at: AT, inbox_published_at: AT }))
const messageOperation = (revision: number): AccountRevisionOperation => ({
  revision: String(revision), event: 'chat_changed', payload: { chat_id: GROUP },
})

afterEach(() => { resetConnectionOwner(); link.client = null; link.wake = null })

async function journalHost() {
  const state = {
    history: [] as AccountRevisionOperation[], first: 1, messages: 0, snapshotRevision: '0',
    holding: null as Promise<void> | null,
  }
  const fixture = await startEncodedRpcFixture(async ({ route, body }) => {
    if (route === 'sync_since') {
      const after = Number(body.p_after_revision), limit = Number(body.p_limit)
      if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new Error('invalid synthetic journal cursor or page size')
      }
      if (after + 1 < state.first) {
        return { status: 409, value: { code: 'P0001', message: 'revision gap after ' + after + ', first available ' + state.first } }
      }
      const pending = state.history.filter(operation => Number(operation.revision) > after)
      return { value: { operations: pending.slice(0, limit), has_more: pending.length > limit } }
    }
    const ids = body.p_chat_ids as string[] | undefined
    if (route === 'my_list') {
      const seq = state.messages
      const revision = state.snapshotRevision
      const preview = seq ? { chat_id: GROUP, id: 'synthetic-message-' + seq, created_at: AT, seq,
        preview: 'synthetic latest message ' + seq, sender_user_id: PEER, content_type: 'text', client_message_id: 'c-' + seq } : null
      const chat = { id: GROUP, kind: 'group', status: 'active', name: GROUP, created_at: AT, next_message_seq: seq + 1 }
      const row = { chat, membership: { ...seats[0], list_v: seq }, preview, head_seq: seq,
        latest_seq: seq, first_unread: null, calls: 0, first_call: null }
      const answer = { ...myListAnswer([row], ids, seats, ME), personal_state_observed_revision: revision }
      if (state.holding) {
        const hold = state.holding
        state.holding = null
        await hold
      }
      return { value: answer }
    }
    if (route === 'list_rosters') return { value: listRostersAnswer(seats, ids, ME, id => id === GROUP) }
    throw new Error('unconfigured test RPC: ' + route)
  })
  return { state, ...fixture }
}

type AccountHost = Awaited<ReturnType<typeof journalHost>>
type AccountRun<T> = (account: {
  host: AccountHost
  repository: Awaited<ReturnType<typeof openImRepository>>
  coordinator: ReturnType<typeof createAccountRevisionCoordinator>
  projection: ReturnType<typeof createChatProjection>
}) => Promise<T>

async function usingAccount<T>(attachList: boolean, run: AccountRun<T>): Promise<T> {
  resetConnectionOwner()
  const host = await journalHost()
  const onlyLoopback: typeof fetch = async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : String(input))
    if (address.origin !== host.url) throw new Error('unexpected fetch outside the isolated fixture')
    return fetch(input, { ...init, redirect: 'error' })
  }
  link.client = createClient(host.url, 'fake-test-key', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false, storageKey: new URL(host.url).host },
    global: { fetch: onlyLoopback },
  })
  try {
    return await runWithHost(host, attachList, run)
  } finally { await host.close() }
}

async function runWithHost<T>(host: AccountHost, attachList: boolean, run: AccountRun<T>): Promise<T> {
  const repository = await openImRepository(ME, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  await repository.transaction(tx => tx.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: '0' }))
  const scope = new AbortController()
  const cursor = () => (CURSOR(repository.snapshot()) as { revision: string }).revision
  const projection = createChatProjection(ME)
  const coordinator = createAccountRevisionCoordinator(ME, repository, {
    ...createSupabaseAccountRevisionSource(),
    readWhole: (signal, again) => projection.readWhole(cursor(), signal, again),
  })
  const harness = createReactHarness()
  const ports: Parameters<typeof useAccountStartBeat>[1] = {
    getImRepository: async () => repository, getRevisionCoordinator: async () => coordinator,
    coordinatorRef: { current: coordinator }, registrationsRef: { current: new Set() },
    paintLocal: () => {}, loadChats: async () => {}, clearChats: () => {}, setChatsLoad: () => {},
    repositoryRef: { current: repository },
  }
  function Beat() { useAccountStartBeat(ME, ports); return null }
  const detach = attachList ? projection.attach({ subscribe: coordinator.subscribe, cursor, signal: () => scope.signal,
    publish: async () => {}, topics: { subscribe: () => {}, unsubscribe: () => {} } }) : () => {}
  try {
    if (attachList) await projection.hydrate('0', scope.signal)
    await harness.render(createElement(Beat))
    coordinator.start()
    await coordinator.whenIdle()
    host.receipts.length = 0
    return await run({ host, repository, coordinator, projection })
  } finally {
    harness.cleanup()
    detach()
    coordinator.stop()
    scope.abort()
    await repository.close()
  }
}

function goOffline() {
  act(() => { noteSocket('close'); noteOs(false) })
  expect(currentLink()).toBe('down')
}
function comeBack() {
  act(() => { noteOs(true); noteSocket('open') })
  expect(currentLink()).toBe('up')
}

async function measure(messages: number) {
  return usingAccount(true, async ({ host, coordinator, projection, repository }) => {
    goOffline()
    host.state.messages = messages
    host.state.history = Array.from({ length: messages }, (_, i) => messageOperation(i + 1))
    host.state.snapshotRevision = String(messages)
    expect(host.receipts).toEqual([])
    comeBack()
    await coordinator.whenIdle()
    await vi.waitFor(() => expect(projection.current().find(row => row.id === GROUP)?.last_message_preview).toBe('synthetic latest message ' + messages))
    expect(CURSOR(repository.snapshot())).toEqual({ revision: String(messages) })
    expect(host.unexpected).toEqual([])
    expect(host.receipts.every(receipt => receipt.status === 200)).toBe(true)
    const routes = Object.fromEntries([...new Set(host.receipts.map(receipt => receipt.route))].sort().map(route => {
      const calls = host.receipts.filter(receipt => receipt.route === route)
      return [route, { calls: calls.length, encodedBytes: calls.reduce((sum, receipt) => sum + receipt.encodedBytes, 0) }]
    }))
    return { messages, routes, journal: host.receipts.filter(receipt => receipt.route === 'sync_since') }
  })
}

it('uses one bounded offline catch-up for the same account at 300 and 3000 messages', async () => {
  const small = await measure(300)
  const large = await measure(3000)
  console.info('[offline-catchup-budget]', JSON.stringify([small, large]))
  const routes = new Set([...Object.keys(small.routes), ...Object.keys(large.routes)])
  // Two decimal digit changes in cursor/preview may change compressed length. Permit 5% + 32 bytes of fixed framing
  // wiggle per route, not one extra request or extra journal pages. The projected group and active account are identical.
  for (const route of routes) {
    const a = small.routes[route] ?? { calls: 0, encodedBytes: 0 }
    const b = large.routes[route] ?? { calls: 0, encodedBytes: 0 }
    expect.soft(b.calls, route + ' call count at 3000 vs 300').toBe(a.calls)
    expect.soft(Math.abs(b.encodedBytes - a.encodedBytes), route + ' gzip body bytes at 3000 vs 300').toBeLessThanOrEqual(Math.ceil(a.encodedBytes * 0.05) + 32)
  }
  for (const { routes } of [small, large]) expect.soft([routes.my_list?.calls, routes.list_rosters?.calls], 'the list and its rosters are read once').toEqual([1, 1])
  expect.soft(Math.max(small.routes.sync_since?.calls ?? 0, large.routes.sync_since?.calls ?? 0), 'one account gap read, regardless of message count').toBeLessThanOrEqual(1)
})

it('does not lose contact, device, profile or group events arriving while a revision gap snapshot is in flight', async () => {
  await usingAccount(false, async ({ host, coordinator, repository }) => {
    const BOUNDARY = 5_000
    const letReply = Promise.withResolvers<void>()
    const seen: Array<{ event: string; revision: string; value: unknown }> = []
    const dispatchOrder: string[] = []
    const types: AccountRevisionEvent[] = ['friendship_changed', 'device_changed', 'agent_changed', 'chat_meta_changed']
    const stop = coordinator.subscribe(types, operations => {
      for (const { event, revision, payload } of operations) {
        const value = event === 'friendship_changed' ? readAliasChange(payload) ?? readContactGroupChange(payload)
          : event === 'device_changed' ? readDeviceRevision(payload)
          : event === 'agent_changed' ? readRenamedMembers([payload])
          : { ...readRevisionResourceKey(payload, 'chat_meta_changed'), ...readAliasChange(payload) }
        seen.push({ event, revision, value })
        dispatchOrder.push(revision)
      }
    }, () => { dispatchOrder.push('snapshot:' + (CURSOR(repository.snapshot()) as { revision: string }).revision) })
    try {
      goOffline()
      host.state.first = BOUNDARY - 1
      host.state.snapshotRevision = String(BOUNDARY)
      host.state.holding = letReply.promise
      comeBack()
      // Wait with a failure diagnostic, not a wall-clock sleep: hold after the real snapshot request took its value.
      await vi.waitFor(() => expect(host.state.holding).toBeNull())
      const events = [
        ['friendship_changed', { change: 'alias', contact_user_id: PEER, alias: 'After boundary' }],
        ['device_changed', { device_id: 'synthetic-device', kind: 'row', tombstone: false }],
        ['agent_changed', { agent_user_id: PEER }],
        ['friendship_changed', { change: 'contact_group', group_id: 'synthetic-label',
          group: { id: 'synthetic-label', name: 'New label', sort_order: 0, member_ids: [PEER] } }],
        ['chat_meta_changed', { chat_id: GROUP, change: 'alias', alias: 'After snapshot' }],
      ] as const
      const next = events.map(([event, payload], index) => ({ revision: String(BOUNDARY + 1 + index), event, payload }))
      host.state.history = next
      const head = next.at(-1)!.revision
      expect(link.wake).not.toBeNull()
      link.wake?.({ revision: head })
      // A known wake arrives during the old snapshot, not as a separate post-snapshot artificial retry.
      expect(CURSOR(repository.snapshot())).toEqual({ revision: '0' })
      letReply.resolve()
      await coordinator.whenIdle()
      await vi.waitFor(() => expect(seen).toHaveLength(next.length))
      expect(dispatchOrder).toEqual(['snapshot:' + BOUNDARY, ...next.map(operation => operation.revision)])
      expect(seen).toEqual([
        { event: 'friendship_changed', revision: '5001', value: { alias: 'After boundary' } },
        { event: 'device_changed', revision: '5002', value: { deviceId: 'synthetic-device', removed: false, row: true, mounts: false } },
        { event: 'agent_changed', revision: '5003', value: [PEER] },
        { event: 'friendship_changed', revision: '5004', value: { groupId: 'synthetic-label',
          group: { id: 'synthetic-label', name: 'New label', sort_order: 0, contactIds: [PEER] } } },
        { event: 'chat_meta_changed', revision: '5005', value: { chatId: GROUP, entityId: null, alias: 'After snapshot' } },
      ])
      expect(CURSOR(repository.snapshot())).toEqual({ revision: head })
      console.info('[offline-gap-boundary]', JSON.stringify({ dispatchOrder, requests: host.receipts }))
      expect(repository.snapshot().view.filter(row => row.key.startsWith('account-revision-operation:'))).toEqual([])
      expect(host.unexpected).toEqual([])
    } finally {
      letReply.resolve()
      stop()
    }
  })
})
