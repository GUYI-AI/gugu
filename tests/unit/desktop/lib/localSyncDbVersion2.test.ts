// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'

// Version 2 of the local IM database: chat rows carry the server's unread fields. A database an older build left at
// version 1 loses its chat rows and its revision cursor at the upgrade (the account snapshot builds them again); its
// other rows stay.
const STORES: Record<string, string[]> = {
  identity: ['accountId', 'id'], chat: ['accountId', 'id'], membership: ['accountId', 'chatId', 'identityId'],
  presence: ['accountId', 'identityId'], outbox: ['accountId', 'id'], view: ['accountId', 'key'], sync_state: ['accountId', 'key'],
}

function olderVersion(factory: IDBFactory, version: 1 | 2): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open('gugu.localSync.v2', version)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('retired_accounts', { keyPath: 'accountId' })
      db.createObjectStore('migration', { keyPath: 'key' }).put({ key: 'legacy', state: 'done' })
      for (const [name, keyPath] of Object.entries(STORES)) db.createObjectStore(name, { keyPath })
      const tx = request.transaction!
      tx.objectStore('chat').put({ accountId: 'a', id: 'chat-1', value: { id: 'chat-1', kind: 'group', name: 'Old', created_at: '2026-11-01T00:00:00Z', unread_count: 4 } })
      tx.objectStore('sync_state').put({ accountId: 'a', key: 'account-revision-cursor', value: { revision: '40' } })
      tx.objectStore('membership').put({ accountId: 'a', chatId: 'chat-1', identityId: 'u-1', value: { role: 'member' } })
      tx.objectStore('presence').put({ accountId: 'a', identityId: 'agent-1', value: { runtime_status: 'online' } })
    }
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  })
}

describe('local IM database upgrades', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('an older build\'s chat rows and revision cursor are dropped at the upgrade; the rest stays', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    await olderVersion(factory, 1)
    const adapter = await openLocalSyncDb(factory)
    const rows = await adapter.loadAccount('a')
    expect(rows.chat).toEqual([])
    expect(rows.sync_state).toEqual([])
    expect(rows.membership.map(row => row.chatId)).toEqual(['chat-1'])
    adapter.close()
    expect(await storeNames(factory)).not.toContain('presence')
  })

  // Version 3: the presence store had one writer (the account snapshot) and no reader; the upgrade drops it and keeps
  // every other row, the revision cursor included.
  it('a version 2 database loses only its presence store at the upgrade', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    await olderVersion(factory, 2)
    const adapter = await openLocalSyncDb(factory)
    const rows = await adapter.loadAccount('a')
    expect(rows.chat.map(row => row.id)).toEqual(['chat-1'])
    expect(rows.sync_state.map(row => row.key)).toEqual(['account-revision-cursor'])
    expect('presence' in rows).toBe(false)
    adapter.close()
    expect(await storeNames(factory)).not.toContain('presence')
  })
})

function storeNames(factory: IDBFactory): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const request = factory.open('gugu.localSync.v2')
    request.onsuccess = () => { const names = [...request.result.objectStoreNames]; request.result.close(); resolve(names) }
    request.onerror = () => reject(request.error)
  })
}
