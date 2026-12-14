// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { requestResult, transactionDone } from '../../../../apps/desktop/src/lib/indexedDbHandle'
import { openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { isStoredConversation, type Conversation } from '../../../../apps/desktop/src/lib/sync/conversation'
import { rowOf } from '../../../../apps/desktop/src/lib/sync/listView'
import { displayIdentity } from '../../../support/testHarness'
import { olderDatabase, olderRow } from './sync/olderBuild'

// The v5 list migration keeps older list cells, people and unsent messages. V6 adds account epochs and reclaim metadata
// without rewriting the v5 rows.
const at = { message_id: 'm3', seq: 3 }
const ROWS = [
  olderRow('room', { name: 'Room', avatar: 'a.png', alias: 'My room', first_unread: at, calls: 2, first_call: at, last_read_seq: 2, next_message_seq: 6,
    latest_call: { ...at, chat_id: 'room', created_at: '2026-11-02T00:00:00.000Z', preview: 'look' }, is_pinned: true, is_muted: true, notification_level: 'none', my_role: 'admin' }),
  olderRow('room/topic', { kind: 'topic', name: 'Topic', source_chat_id: 'room', last_message_preview: null, last_message_at: null, last_message_send_group_size: null }),
  olderRow('direct', { kind: 'dm', name: '', public_id: null, peer_user_id: 'peer', peer_alias: 'Bee', my_role: undefined, last_message_send_group_size: 3 }),
  olderRow('own-agent', { kind: 'dm', name: '', peer_user_id: 'agent', peer_alias: null, my_role: undefined, last_message_preview: null,
    last_message_at: '2026-11-03T00:00:00.000Z', native_personal_activity_at: '2026-11-03T00:00:00.000Z', native_personal_activity_revision: '9' }),
]
const unsent = {
  clientMessageId: 'unsent', chatId: 'room', senderUserId: 'a', state: 'failed', attempts: 3, lastError: 'offline', enqueuedAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
  payload: { content: 'kept', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
}

async function upgraded(version: 1 | 2, chats: readonly object[]) {
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const factory = new IDBFactory()
  await olderDatabase(factory, version, {
    chat: chats.map(value => ({ accountId: 'a', id: (value as { id: string }).id, value })),
    identity: [{ accountId: 'a', id: 'peer', value: displayIdentity('peer') }],
    outbox: [{ accountId: 'a', id: 'unsent', value: unsent }],
    sync_state: [{ accountId: 'a', key: 'account-revision-cursor', value: { revision: '40' } }],
    membership: [{ accountId: 'a', chatId: 'room', identityId: 'u-1', value: { role: 'member' } }],
    presence: [{ accountId: 'a', identityId: 'agent-1', value: { runtime_status: 'online' } }],
  })
  const adapter = await openLocalSyncDb(factory)
  const rows = await adapter.loadAccount('a')
  adapter.close()
  const drawn = rows.chat.map((row) => {
    expect(isStoredConversation(row.value)).toBe(true)
    return rowOf(row.value as Conversation, () => row.alias as string | null, new Map())!
  })
  return { factory, rows, drawn }
}

describe('local IM database upgrades', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([1, 2] as const)('from version %i: the list is drawn as it was, and people and unsent messages stay', async (version) => {
    const { factory, rows, drawn } = await upgraded(version, ROWS)
    expect(drawn.map(row => row.id).sort()).toEqual(['direct', 'own-agent', 'room', 'room/topic'])
    for (const row of drawn) {
      expect(row).toMatchObject(ROWS.find(old => old.id === row.id)!)
    }
    expect(rows.identity.map(row => row.id)).toEqual(['peer'])
    expect(rows.outbox.map(row => row.value)).toEqual([unsent])
    expect((await storeNames(factory)).sort()).toEqual(['account_epochs', 'account_reclaim', 'chat', 'identity', 'migration', 'outbox', 'profile', 'retired_accounts', 'roster'])
  })

  it('upgrades a populated current-name v5 database in place without deleting its queue or retirement mark', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    await seedCurrentVersionFive(factory)
    const adapter = await openLocalSyncDb(factory)
    try {
      const account = await adapter.loadAccount('a')
      expect(account.identity.map(row => row.id)).toEqual(['peer'])
      expect(account.outbox.map(row => row.value)).toEqual([unsent])
      await expect(adapter.commit([{ type: 'put', store: 'outbox', value: { accountId: 'retired', id: 'late', value: { ...unsent, senderUserId: 'retired', clientMessageId: 'late' } } }])).rejects.toThrow('retired')

      const db = await requestResult(factory.open('gugu.localSync.v2'))
      try {
        expect(db.version).toBe(6)
        expect([...db.objectStoreNames]).toEqual(['account_epochs', 'account_reclaim', 'chat', 'identity', 'migration', 'outbox', 'profile', 'retired_accounts', 'roster'])
        const tx = db.transaction(['account_epochs', 'account_reclaim', 'migration'])
        const done = transactionDone(tx)
        const epochs = tx.objectStore('account_epochs')
        const reclaim = tx.objectStore('account_reclaim')
        expect([epochs.keyPath, reclaim.keyPath]).toEqual([null, 'accountId'])
        expect([...epochs.indexNames, ...reclaim.indexNames]).toEqual([])
        expect(await Promise.all([
          requestResult(epochs.count()),
          requestResult(reclaim.count()),
          requestResult(tx.objectStore('migration').get('legacy')),
        ])).toEqual([0, 0, { key: 'legacy', state: 'done' }])
        await done
      } finally { db.close() }
    } finally { adapter.close() }
  })

  it('a row from before the unread fields shows no unread; a row that is not one is left out and the others stay', async () => {
    const { first_unread: _f, calls: _c, first_call: _o, latest_call: _l, ...counted } = olderRow('counted')
    const { drawn } = await upgraded(1, [{ ...counted, unread_count: 4 }, { id: 'torn', kind: 'group' }, olderRow('whole')])
    expect(drawn.map(row => [row.id, row.first_unread, row.calls])).toEqual([['counted', null, 0], ['whole', null, 0]])
  })
})

async function seedCurrentVersionFive(factory: IDBFactory): Promise<void> {
  const request = factory.open('gugu.localSync.v2', 5)
  request.onupgradeneeded = () => {
    const db = request.result
    for (const name of ['chat', 'identity', 'outbox', 'profile', 'roster']) db.createObjectStore(name, { keyPath: ['accountId', 'id'] })
    db.createObjectStore('retired_accounts', { keyPath: 'accountId' }).put({ accountId: 'retired' })
    db.createObjectStore('migration', { keyPath: 'key' }).put({ key: 'legacy', state: 'done' })
    request.transaction!.objectStore('identity').put({ accountId: 'a', id: 'peer', value: displayIdentity('peer') })
    request.transaction!.objectStore('outbox').put({ accountId: 'a', id: 'unsent', value: unsent })
  }
  const db = await requestResult(request)
  db.close()
}

function storeNames(factory: IDBFactory): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const request = factory.open('gugu.localSync.v2')
    request.onsuccess = () => { const names = [...request.result.objectStoreNames]; request.result.close(); resolve(names) }
    request.onerror = () => reject(request.error)
  })
}
