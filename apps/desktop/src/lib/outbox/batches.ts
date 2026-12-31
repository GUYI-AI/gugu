import type { OutboxItem, OutboxStorage } from './core'

export const OUTBOX_BATCH_ROWS = 32
export const OUTBOX_BATCH_BYTES = 128 * 1024
const PENDING_ROWS = 256
const PENDING_BYTES = 1024 * 1024
const encoder = new TextEncoder()

/** Logical UTF-8 size, not IndexedDB's implementation-specific clone or disk size. */
export function outboxBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength
}

/**
 * What a write stores: its own copy, of plain data only. A caller's proxy (observable state) reads as the object it
 * stands for, which IndexedDB cannot do; anything that is not data is refused by the name of its field.
 */
export function outboxData<T>(value: T, path = 'payload'): T {
  const tag = Object.prototype.toString.call(value).slice(8, -1)
  if (Array.isArray(value)) return value.map((entry, index) => outboxData(entry, `${path}[${index}]`)) as T
  if (tag === 'Object' && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as object).map(([key, entry]) => [key, outboxData(entry, `${path}.${key}`)])) as T
  }
  if (value === null || ['undefined', 'string', 'number', 'boolean'].includes(typeof value)) return value
  throw new DOMException(`Outbox ${path} is not plain data (${tag})`, 'DataCloneError')
}

export type OutboxRowFailure = { id: string; name: 'DataError' | 'DataCloneError' | 'AccountMismatch' }

/** The transaction committed all rows except these; never raised for a transaction that aborted. */
export class OutboxRowFailures extends Error {
  constructor(readonly rows: readonly OutboxRowFailure[]) {
    super(`Outbox rejected ${rows.length} row(s): ${rows.map(row => row.name).join(', ')}`)
  }
}

function measure(owner: string, puts: readonly OutboxItem[], removes: readonly string[]) {
  return puts.reduce((size, row) => size + outboxBytes(row), 0) +
    removes.reduce((size, id) => size + outboxBytes([owner, id]), 0)
}

export function fitsOutboxBatch(owner: string, puts: readonly OutboxItem[], removes: readonly string[] = []): boolean {
  return puts.length + removes.length <= OUTBOX_BATCH_ROWS && measure(owner, puts, removes) <= OUTBOX_BATCH_BYTES
}

/** One indivisible legacy/large payload owns a transaction rather than failing or sharing its pressure. */
export function* outboxPages(rows: readonly OutboxItem[]): Iterable<OutboxItem[]> {
  let page: OutboxItem[] = []
  let bytes = 0
  for (const row of rows) {
    const size = outboxBytes(row)
    if (page.length && (page.length >= OUTBOX_BATCH_ROWS || bytes + size > OUTBOX_BATCH_BYTES)) {
      yield page
      page = []
      bytes = 0
    }
    page.push(row)
    bytes += size
  }
  if (page.length) yield page
}

type Group = {
  owner: string
  atomic: boolean
  puts: readonly OutboxItem[]
  removes: readonly string[]
  bytes: number
  rows: number
  keys: Set<string>
  resolve: () => void
  reject: (error: unknown) => void
}

/**
 * FIFO by submission (including admissions waiting for space). Start an idle writer immediately. Only work
 * already queued behind a transaction can be collected, and only for the same account and disjoint keys.
 * A group resolves after its successful commit. A row rejection affects only its own group;
 * an aborted transaction rejects its entire batch, without replay.
 */
export function createOutboxWriter(storage: OutboxStorage) {
  const queue: Group[] = []
  let admission: Promise<unknown> = Promise.resolve()
  let active = false
  let pendingRows = 0
  let pendingBytes = 0
  let room: (() => void) | undefined

  function takeBatch(): Group[] {
    const first = queue.shift()!
    const batch = [first]
    // Discard replaces dependent rows and deletes their parent atomically.
    if (first.atomic) return batch
    const keys = new Set(first.keys)
    let { rows, bytes } = first
    for (let next = queue[0]; next; next = queue[0]) {
      if (next.atomic || next.owner !== first.owner || rows + next.rows > OUTBOX_BATCH_ROWS || bytes + next.bytes > OUTBOX_BATCH_BYTES ||
        [...next.keys].some(key => keys.has(key))) break
      queue.shift()
      batch.push(next)
      rows += next.rows
      bytes += next.bytes
      for (const key of next.keys) keys.add(key)
    }
    return batch
  }

  function rejectBatch(batch: Group[], error: unknown): void {
    if (!(error instanceof OutboxRowFailures)) {
      for (const group of batch) group.reject(error)
      return
    }
    for (const group of batch) {
      const failures = error.rows.filter(row => group.keys.has(row.id))
      if (failures.length) group.reject(new OutboxRowFailures(failures))
      else group.resolve()
    }
  }

  async function run(): Promise<void> {
    while (queue.length) {
      const batch = takeBatch()
      try {
        const first = batch[0]!
        await storage.write(first.owner, batch.flatMap(group => group.puts), batch.flatMap(group => group.removes), first.atomic)
        for (const group of batch) group.resolve()
      } catch (error) {
        rejectBatch(batch, error)
      } finally {
        for (const group of batch) {
          pendingRows -= group.rows
          pendingBytes -= Math.min(group.bytes, PENDING_BYTES)
        }
        room?.()
        room = undefined
      }
    }
    active = false
  }

  function submit(owner: string, puts: readonly OutboxItem[], removes: readonly string[], atomic = false): Promise<void> {
    const rows = puts.length + removes.length
    if (!rows) return Promise.resolve()
    const bytes = measure(owner, puts, removes)
    if (rows > OUTBOX_BATCH_ROWS || rows > 1 && bytes > OUTBOX_BATCH_BYTES) {
      return Promise.reject(new Error('Outbox write must be split before submitting it'))
    }
    // Pinned to the caller's account. A reserved oversized singleton consumes the whole queue budget.
    const reservation = Math.min(bytes, PENDING_BYTES)
    const prior = admission
    let enter!: Promise<void>
    const written = new Promise<void>((resolve, reject) => {
      enter = prior.then(async () => {
        while (pendingRows && (pendingRows + rows > PENDING_ROWS || pendingBytes + reservation > PENDING_BYTES)) {
          await new Promise<void>(resume => { room = resume })
        }
        pendingRows += rows
        pendingBytes += reservation
        queue.push({ owner, atomic, puts, removes, bytes, rows, keys: new Set([...puts.map(row => row.id), ...removes]),
          resolve, reject })
        if (!active) {
          active = true
          void run()
        }
      })
      void enter.catch(reject)
    })
    admission = enter.catch(() => undefined)
    return written
  }

  return { submit }
}
