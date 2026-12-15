import { createIndexedDbHandle, transactionDone } from '../indexedDbHandle'
import { OUTBOX_BATCH_BYTES, OUTBOX_BATCH_ROWS, outboxBytes } from './batches'
import type { OutboxItem, OutboxStorage } from './core'

async function readPage(db: IDBDatabase, accountId: string, after: IDBValidKey | undefined) {
  const tx = db.transaction('items')
  const done = transactionDone(tx)
  const rows: OutboxItem[] = []
  let bytes = 0
  let next: IDBValidKey | undefined
  const request = tx.objectStore('items').openCursor(IDBKeyRange.bound(after ?? [accountId], [accountId, []], after !== undefined))
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return
    const item: OutboxItem = cursor.value
    rows.push(item)
    bytes += outboxBytes(item)
    // Existing values have no size index. Stop before asking for another value, never skip the crossing row.
    if (rows.length >= OUTBOX_BATCH_ROWS || bytes >= OUTBOX_BATCH_BYTES) next = cursor.primaryKey
    else cursor.continue()
  }
  await done
  return { rows, next }
}

async function writeRows(db: IDBDatabase, accountId: string, puts: readonly OutboxItem[], removes: readonly string[]) {
  for (const item of puts) {
    if (item.accountId !== accountId) throw new Error(`outbox row ${item.id} belongs to another account`)
  }
  const tx = db.transaction('items', 'readwrite')
  const done = transactionDone(tx)
  const store = tx.objectStore('items')
  try {
    for (const item of puts) store.put(item)
    for (const id of removes) store.delete([accountId, id])
  } catch (error) {
    // A synchronous DataCloneError must not commit puts already queued before it.
    tx.abort()
    await done.catch(() => undefined)
    throw error
  }
  await done
}

/**
 * Its own database: rebuilding the message cache or taking a cold snapshot never touches unsent writes.
 */
export function openOutboxStorage(factory: IDBFactory = indexedDB): OutboxStorage {
  const handle = createIndexedDbHandle(() => new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('gugu.outbox.v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: ['accountId', 'id'] })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }))
  return {
    async list(accountId) {
      const db = await handle.get()
      const rows: OutboxItem[] = []
      let next: IDBValidKey | undefined
      do {
        const page = await readPage(db, accountId, next)
        rows.push(...page.rows)
        next = page.next
      } while (next !== undefined)
      return rows
    },
    async write(accountId, puts, removes) {
      await writeRows(await handle.get(), accountId, puts, removes)
    },
  }
}
