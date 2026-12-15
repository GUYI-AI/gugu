import { createIndexedDbHandle, transactionDone } from '../indexedDbHandle'
import { OUTBOX_BATCH_BYTES, OUTBOX_BATCH_ROWS, OutboxRowFailures, outboxBytes, type OutboxRowFailure } from './batches'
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

function isDomException(error: unknown): error is DOMException {
  return Object.prototype.toString.call(error) === '[object DOMException]'
}

function putRow(store: IDBObjectStore, accountId: string, item: OutboxItem): OutboxRowFailure | undefined {
  if (item.accountId !== accountId) return { id: item.id, name: 'AccountMismatch' }
  try {
    store.put(item)
  } catch (error) {
    // A synchronous clone/key rejection queued no request. Request errors are deliberately left
    // to IndexedDB's default abort; a database failure must not masquerade as a rejected row.
    if (!isDomException(error) || (error.name !== 'DataError' && error.name !== 'DataCloneError')) throw error
    return { id: item.id, name: error.name }
  }
}

async function writeRows(db: IDBDatabase, accountId: string, puts: readonly OutboxItem[], removes: readonly string[], atomic: boolean) {
  const tx = db.transaction('items', 'readwrite')
  const done = transactionDone(tx)
  const failures: OutboxRowFailure[] = []
  try {
    const store = tx.objectStore('items')
    for (const item of puts) {
      const failure = putRow(store, accountId, item)
      if (!failure) continue
      // Do not delete the parent unless all replacement puts for its dependents can commit.
      if (atomic) throw new Error(`Outbox replacement rejected: ${failure.name}`)
      failures.push(failure)
    }
    for (const id of removes) store.delete([accountId, id])
  } catch (error) {
    // If IndexedDB has already aborted there is nothing left to cancel, but still observe done.
    try {
      tx.abort()
    } catch (abortError) {
      if (!isDomException(abortError) || abortError.name !== 'InvalidStateError') throw abortError
    } finally {
      await done.catch(() => undefined)
    }
    throw error
  }
  await done
  if (failures.length) throw new OutboxRowFailures(failures)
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
    async write(accountId, puts, removes, atomic = false) {
      await writeRows(await handle.get(), accountId, puts, removes, atomic)
    },
  }
}
