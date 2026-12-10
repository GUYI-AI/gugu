import { afterEach, expect, it, vi } from 'vitest'
import { message, displayIdentity } from '../../../support/testHarness'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { confirmSentMessage, imSelectors, openImRepository, type OutboxRecord } from '../../../../apps/desktop/src/lib/imRepository'
import { createAccountRevisionCoordinator, type AccountRevisionCoordinator } from '../../../../apps/desktop/src/lib/accountRevisionCoordinator'
import type { AccountRevisionOperation } from '../../../../apps/desktop/src/lib/accountRevisionRuntime'
import { ingestMessages } from '../../../../apps/desktop/src/lib/messageIngest'
import { clearMessageWindows, initializeMessageWindows, messageWindow, publishMessageWindows, setMessageWindow } from '../../../../apps/desktop/src/lib/messageWindows'
import { ChatWindowCache } from '../../../../apps/desktop/src/store/chatWindowCache'
import { bindRepositoryMessageCache } from '../../../../apps/desktop/src/store/chatDiskWindow'
import { createChatProjection, readProjectionCursor } from '../../../../apps/desktop/src/lib/chatProjection'

// Keep this Node-only fixture offline; the real Supabase module initializes browser storage on import.
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, identityDb: {} }))

// Account revisions reach the one message store (here its IndexedDB adapter, as on the phone; the desktop runs the same
// contract over SQLite, see im-messages/contract.db.test.ts). A new message no longer comes this way: its conversation's
// and my list's channels bring it (@@@message-arrivals); message_created writes nothing and holds nothing back.
const stops: Array<() => void> = []
afterEach(() => { for (const stop of stops.splice(0)) stop(); clearMessageWindows('viewer'); vi.useRealTimers() })
const row = (id: string, seq = 1) => message({ id, seq, chat_id: 'room', sender_user_id: 'peer', to_user_ids: ['viewer'] })
const arrival = (revision: string, id: string, body: unknown = row(id)): AccountRevisionOperation => ({
  revision, event: 'message_created', payload: { chat_id: 'room', entity_id: id, message: body },
})
const membership = (revision: string, left: boolean, userId = 'viewer'): AccountRevisionOperation => ({
  revision, event: 'chat_members_changed', payload: { chat_id: 'room', user_id: userId, kind: 'roster', tombstone: left },
})
const stored = () => messageWindow('viewer', 'room')?.map(item => item.id)

async function rig(initial: AccountRevisionOperation[] = []) {
  const repository = await openImRepository('viewer', { adapter: createMemoryLocalSyncDb() })
  await repository.transaction(tx => tx.putSyncState('account-revision-cursor', { revision: '0' }))
  const cache = new ChatWindowCache('viewer')
  stops.push(bindRepositoryMessageCache(repository, cache))
  const operations = [...initial]
  let wake!: (head?: string | null) => void
  const coordinator: AccountRevisionCoordinator = createAccountRevisionCoordinator('viewer', repository, {
    syncSince: async cursor => ({ operations: operations.filter(op => BigInt(op.revision) > BigInt(cursor)), hasMore: false }),
    subscribeWake: (_account, onWake) => { wake = onWake; return () => undefined },
    resnapshot: async () => { throw new Error('unexpected account snapshot') },
  })
  stops.push(() => { coordinator.stop(); repository.close() })
  coordinator.start()
  await coordinator.whenIdle()
  return { repository, coordinator, cache,
    send(...next: AccountRevisionOperation[]) { operations.push(...next); wake(next.at(-1)!.revision); return coordinator.whenIdle() },
  }
}

// What the store may keep follows my seat cell in the chat projection and the topic lists (@@@watcher-topics); the
// account log's copy of my own leaving writes nothing to it.
it('my own leaving on the account log writes nothing to the store', async () => {
  const r = await rig()
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('before', 1) }] })
  await r.send(membership('1', true))
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('after', 3) }] })
  expect(stored()).toEqual(['before', 'after'])
})
it('membership changes for another member do not revoke this account or refuse its messages', async () => {
  const r = await rig()
  await r.send(membership('1', true, 'peer'))
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('still-authorized', 2) }] })
  expect(stored()).toEqual(['still-authorized'])
})
it('writes a confirmed send into the message store', async () => {
  const r = await rig()
  const sent = row('sent', 3)
  await confirmSentMessage(r.repository, { clientMessageId: 'sent' } as OutboxRecord, sent)
  expect(stored()).toEqual(['sent'])
})

// Messages reach the store from the conversation channels (chat:<id>, delivery contract 6.1): what the account stream
// still says about a message or a chat (a refreshed body, a deletion, a tombstone) is not a store write.
it('the account stream writes nothing to the store: a refresh, a deletion or a chat tombstone leaves the stored row', async () => {
  const r = await rig()
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('card') }] })
  await r.send(
    { revision: '1', event: 'chat_changed', payload: { chat_id: 'room', message_id: 'card', message: null } },
    { revision: '2', event: 'chat_changed', payload: { chat_id: 'room', message_id: 'card', message: { ...row('card'), content: 'edited' } } },
    { revision: '3', event: 'message_deleted', payload: { chat_id: 'room', entity_id: 'card' } },
    { revision: '4', event: 'chat_changed', payload: { chat_id: 'room', tombstone: true } },
  )
  expect(messageWindow('viewer', 'room')).toMatchObject([{ id: 'card', content: row('card').content }])
})

it('a store re-read of unchanged rows keeps the published rows and does not publish again', () => {
  initializeMessageWindows('viewer')
  const publish = vi.fn()
  publishMessageWindows('viewer', publish)
  const first = row('kept', 1)
  setMessageWindow('viewer', 'room', null, [first])
  setMessageWindow('viewer', 'room', null, [{ ...first }])
  expect(publish).toHaveBeenCalledTimes(1)
  expect(messageWindow('viewer', 'room')![0]).toBe(first)
  setMessageWindow('viewer', 'room', null, [{ ...first, content: 'edited' }])
  expect(publish).toHaveBeenCalledTimes(2)
})

// @@@selected-change: a write to other tables (every message write touches cursors and views) must not call an identities
// subscriber again with the same map. The chat store feeds it to a React setter, which keeps every same-value call queued
// until the provider renders again.
it('calls a repository subscriber again only when what it selected changed', async () => {
  const repository = await openImRepository('viewer', { adapter: createMemoryLocalSyncDb() })
  const seen: string[][] = []
  repository.subscribe(imSelectors.identitiesById, (identities) => seen.push(Object.keys(identities)))
  await repository.transaction(tx => tx.putSyncState('account-revision-cursor', { revision: '1' }))
  await repository.transaction(tx => tx.putView('active-chat', 'room'))
  await repository.transaction(tx => tx.putIdentity(displayIdentity('peer')))
  await repository.transaction(tx => tx.putIdentity(displayIdentity('peer')))
  expect(seen).toEqual([[], ['peer']])
})

// Seen on the product 11-29: with no conversation open a read revision had no consumer, and as the head of the inbox it
// held back every later one (a deletion from another device never reached the list). A revision no consumer claims now,
// of an event this client no longer knows or of one whose surface is not mounted, is acknowledged with its batch.
it.each(['group_collab_changed', 'presence_changed'])('%s does not reach the list or hold back later revisions', async (legacyEvent) => {
  const r = await rig()
  const projection = createChatProjection('viewer')
  // Keep the real coordinator and list registration; observe what reaches the planner without reading the cloud.
  const advance = vi.spyOn(projection, 'advance').mockResolvedValue(null)
  const controller = new AbortController()
  const detach = projection.attach({
    subscribe: r.coordinator.subscribe,
    cursor: () => readProjectionCursor(r.repository),
    signal: () => controller.signal,
    publish: async () => undefined,
    topics: { subscribe: () => undefined, unsubscribe: () => undefined },
  })
  stops.unshift(() => { controller.abort(); detach() })
  const seat = vi.fn()
  r.coordinator.subscribe('chat_members_changed', seat, () => undefined)
  await r.send(
    { revision: '1', event: 'member_read_changed', payload: { chat_id: 'room', entity_id: 'viewer', version: 2, stream_id: 'main:room' } },
    { revision: '2', event: 'delivery_changed', payload: { chat_id: 'room', entity_id: 'm1', device_id: 'd1', status: 'read' } },
    { revision: '3', event: 'member_stream_read_changed', payload: { chat_id: 'room', entity_id: 'viewer' } },
    { revision: '4', event: 'message_deleted', payload: { chat_id: 'room', entity_id: 'm1' } },
    { revision: '5', event: legacyEvent, payload: { chat_id: 'room', entity_id: 'room' } },
    { revision: '6', event: 'chat_members_changed', payload: { chat_id: 'room', user_id: 'viewer', kind: 'own', tombstone: false } },
    arrival('7', 'not-stored'),
    { revision: '8', event: 'chat_meta_changed', payload: { chat_id: 'room', change: 'alias', alias: 'Renamed' } },
  )
  expect(seat.mock.calls.flatMap(([operations]) => operations.map((operation: AccountRevisionOperation) => operation.revision))).toEqual(['6'])
  expect(advance.mock.calls.map(([operations]) => operations)).toEqual([[
    { revision: '8', event: 'chat_meta_changed', chatId: 'room', entityId: null, alias: { alias: 'Renamed' } },
  ]])
  expect(stored() ?? []).toEqual([])
  expect(readProjectionCursor(r.repository)).toBe('8')
  // All acknowledged: none stays in the inbox.
  expect(r.repository.snapshot().view.filter(view => view.key.startsWith('account-revision-operation:'))).toEqual([])
})
