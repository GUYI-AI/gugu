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
import { serializeComposerCard, type QuestionCard } from '../../../../packages/core/src/shared/ui/taskCardModels'
import { messageRevisionWrites } from '../../../../apps/desktop/src/lib/messageRevisionWrites'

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
  })
  stops.push(() => { coordinator.stop(); repository.close() })
  coordinator.start()
  await coordinator.whenIdle()
  return { repository, coordinator, cache,
    send(...next: AccountRevisionOperation[]) { operations.push(...next); wake(next.at(-1)!.revision); return coordinator.whenIdle() },
  }
}

it('membership rejoin lets the store take a new body after the revoked interval', async () => {
  const r = await rig()
  await r.send(membership('1', true), membership('2', false))
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('after-rejoin', 3) }], revisions: [] })
  expect(stored()).toEqual(['after-rejoin'])
})
it('membership changes for another member do not revoke this account or refuse its messages', async () => {
  const r = await rig()
  await r.send(membership('1', true, 'peer'))
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('still-authorized', 2) }], revisions: [] })
  expect(stored()).toEqual(['still-authorized'])
})
it('writes a confirmed send into the message store', async () => {
  const r = await rig()
  const sent = row('sent', 3)
  await confirmSentMessage(r.repository, { clientMessageId: 'sent' } as OutboxRecord, sent)
  expect(stored()).toEqual(['sent'])
})

it('updates the original phone card, preserves it through stale window reads', async () => {
  const card: QuestionCard = { v: 1, type: 'question', text: 'Choose', options: ['Yes'], ownerUserId: 'peer',
    questionId: 'agent-question:card', sessionId: 'session', projectId: 'project', deviceId: 'device', machineLabel: 'Mac' }
  const before = { ...row('card'), content_type: 'card' as const, content: serializeComposerCard(card) }
  const after = { ...before, content: serializeComposerCard({ ...card, settled: { state: 'answered', at: 'now', answers: [{ selected: ['Yes'] }] } }) }
  const r = await rig()
  await ingestMessages('viewer', { writes: [{ type: 'put', message: before }], revisions: [] })
  r.coordinator.subscribe('chat_changed', vi.fn())
  const refresh: AccountRevisionOperation = { revision: '1', event: 'chat_changed', payload: { chat_id: 'room', message_id: 'card', message: after } }
  await r.send(refresh)
  expect(messageWindow('viewer', 'room')).toMatchObject([{ id: 'card', seq: 1, content: after.content }])
  expect(r.cache.rows('room')).toMatchObject([{ id: 'card', content: after.content }])
  // A page requested before the settlement committed lands later: the store's merge keeps the settled card.
  await ingestMessages('viewer', { writes: [{ type: 'put', message: before }], revisions: [] })
  expect(messageWindow('viewer', 'room')![0]!.content).toBe(after.content)
  expect(messageRevisionWrites('viewer', [refresh], '1').revisions).toMatchObject([{ revision: '1', writes: [{ type: 'put', message: { id: 'card', content: after.content } }] }])
})

it('removes an inaccessible refreshed body and rejects a refresh crossing the chat boundary', async () => {
  const r = await rig()
  await ingestMessages('viewer', { writes: [{ type: 'put', message: row('card') }], revisions: [] })
  r.coordinator.subscribe('chat_changed', vi.fn())
  const missing: AccountRevisionOperation = { revision: '1', event: 'chat_changed', payload: { chat_id: 'room', message_id: 'card', message: null } }
  await r.send(missing)
  expect(stored() ?? []).toEqual([])
  expect(messageRevisionWrites('viewer', [missing], '1').revisions).toMatchObject([{ writes: [{ type: 'delete', chatId: 'room', id: 'card' }] }])
  expect(() => messageRevisionWrites('viewer', [{ ...missing, payload: { chat_id: 'wrong-room', message_id: 'card', message: row('card') } }], '1')).toThrow('malformed message')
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
// held back every later one (a deletion from another device never reached the list).
it('a message-class revision no open conversation claims does not hold back the ones after it', async () => {
  const r = await rig()
  const seat = vi.fn()
  r.coordinator.subscribe('chat_members_changed', seat)
  await r.send(
    { revision: '1', event: 'member_read_changed', payload: { chat_id: 'room', entity_id: 'viewer', version: 2, stream_id: 'main:room' } },
    { revision: '2', event: 'delivery_changed', payload: { chat_id: 'room', entity_id: 'm1', device_id: 'd1', status: 'read' } },
    { revision: '3', event: 'member_stream_read_changed', payload: { chat_id: 'room', entity_id: 'viewer' } },
    { revision: '4', event: 'message_deleted', payload: { chat_id: 'room', entity_id: 'm1' } },
    { revision: '5', event: 'chat_members_changed', payload: { chat_id: 'room', user_id: 'viewer', kind: 'own', tombstone: false } },
    arrival('6', 'not-stored'),
  )
  expect(seat.mock.calls.flatMap(([operations]) => operations.map((operation: AccountRevisionOperation) => operation.revision))).toEqual(['5'])
  expect(stored() ?? []).toEqual([])
  // All acknowledged: none stays in the inbox.
  expect(r.repository.snapshot().view.filter(view => view.key.startsWith('account-revision-operation:'))).toEqual([])
})
