import { transactionDone } from '@/lib/indexedDbHandle'

// Only timeline is a disposable cache. Its legacy layouts used "device:session"
// and "native:" manifest/chunk keys; the new rows occupy this reserved prefix.
export const TIMELINE_KEY_PREFIX = 'bounded:'
const PREFIX_END = 'bounded;'
const LEGACY_INDEX_KEY = 'timeline-index'
const BATCH_KEYS = 32
const BATCH_KEY_BYTES = 8 * 1024
const YIELD_MS = 250
const encoder = new TextEncoder()

type Batch = { count: number; bytes: number }

function scanLegacyKeys(
  transaction: IDBTransaction, timeline: IDBObjectStore, ranges: readonly IDBKeyRange[], batch: Batch,
): void {
  const [range, ...rest] = ranges
  if (!range) {
    // An empty pass proved both key ranges are clear in this transaction. Never
    // read the old directory: a crash or old prune could leave orphan chunks.
    if (batch.count === 0) transaction.objectStore('meta').delete(LEGACY_INDEX_KEY)
    return
  }
  const request = timeline.openKeyCursor(range)
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return scanLegacyKeys(transaction, timeline, rest, batch)
    const key = cursor.primaryKey as string
    const bytes = encoder.encode(key).byteLength
    if (batch.count > 0 && batch.bytes + bytes > BATCH_KEY_BYTES) return
    // The values are never read into JS. An old key larger than the entire
    // budget is indivisible: remove it on its own so it cannot stall the sweep.
    timeline.delete(key)
    batch.count++
    batch.bytes += bytes
    if (batch.count < BATCH_KEYS && batch.bytes < BATCH_KEY_BYTES) cursor.continue()
  }
}

function sweepLegacyBatch(db: IDBDatabase): Promise<boolean> {
  const transaction = db.transaction(['timeline', 'meta'], 'readwrite')
  const batch = { count: 0, bytes: 0 }
  const done = transactionDone(transaction)
  // IndexedDB sorts strings before binary keys. Skip the entire live string
  // prefix without reading or iterating over new rows.
  scanLegacyKeys(transaction, transaction.objectStore('timeline'), [
    IDBKeyRange.bound('', TIMELINE_KEY_PREFIX, false, true),
    IDBKeyRange.bound(PREFIX_END, new ArrayBuffer(0), false, true),
  ], batch)
  return done.then(() => batch.count === 0)
}

export function scheduleLegacyTimelineCleanup(db: IDBDatabase, onError: (error: unknown) => void): void {
  const schedule = () => {
    setTimeout(() => {
      void sweep()
    }, YIELD_MS)
  }
  const sweep = async () => {
    try {
      if (!(await sweepLegacyBatch(db))) schedule()
    } catch (error) {
      // A committed deletion is the checkpoint. On the next open, the sweep
      // starts with the remaining keys; an aborted batch loses no progress
      // from earlier batches.
      onError(error)
    }
  }
  schedule()
}
