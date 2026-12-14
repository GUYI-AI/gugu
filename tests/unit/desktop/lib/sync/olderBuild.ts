import type { ChatItem } from '@gugu/core/shared/types/chat'

/** A row of the list as the builds before local database version 5 stored it. */
export const olderRow = (id: string, over: Partial<ChatItem> = {}): ChatItem => ({
  id, public_id: 7, kind: 'group', status: 'active', name: id, avatar: null, alias: null, created_at: '2026-11-01T00:00:00.000Z',
  last_message_at: '2026-11-02T00:00:00.000Z', last_message_preview: 'stored words', last_message_notice: null, last_message_send_group_size: null,
  first_unread: null, calls: 0, first_call: null, latest_call: null, pinned_message_id: null, last_read_seq: 4, next_message_seq: 5,
  is_pinned: false, is_muted: false, notification_level: 'all', my_role: 'member', source_chat_id: null, ...over,
})

const STORES: Record<string, string[]> = {
  identity: ['accountId', 'id'], chat: ['accountId', 'id'], membership: ['accountId', 'chatId', 'identityId'],
  presence: ['accountId', 'identityId'], outbox: ['accountId', 'id'], view: ['accountId', 'key'], sync_state: ['accountId', 'key'],
}

/** The local database as version 1 or 2 of it left it, holding these rows. */
export function olderDatabase(factory: IDBFactory, version: 1 | 2, rows: Partial<Record<string, readonly object[]>>): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open('gugu.localSync.v2', version)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('retired_accounts', { keyPath: 'accountId' })
      db.createObjectStore('migration', { keyPath: 'key' }).put({ key: 'legacy', state: 'done' })
      for (const [name, keyPath] of Object.entries(STORES)) {
        const store = db.createObjectStore(name, { keyPath })
        for (const row of rows[name] ?? []) store.put(row)
      }
    }
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  })
}
