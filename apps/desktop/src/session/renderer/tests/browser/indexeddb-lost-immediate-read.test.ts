import { expect, it } from 'vitest'
import { openOutboxStorage } from '@/lib/outbox/storage'
import type { OutboxItem } from '@/lib/outbox/core'

// A real browser's IndexedDB: the order that matters here (the store's own abort handler rejects, its caller's next
// operation runs at the microtask checkpoint after that handler, before the event reaches the connection's bubbling
// listeners) only exists with native event dispatch.
for (const message of ['Connection to Indexed Database server lost. Refresh the page to try again',
  'An internal error was encountered in the Indexed Database server']) {
  it(`the read right after a write lost with "${message}" opens a new connection`, async () => {
    const connections: IDBDatabase[] = []
    const factory = {
      open: (name: string, version?: number) => {
        const request = indexedDB.open(name, version)
        request.addEventListener('success', () => { connections.push(request.result) })
        return request
      },
    } as IDBFactory
    const account = `lost-${crypto.randomUUID()}`
    const storage = openOutboxStorage(factory)
    await storage.list(account)
    // WebKit after its storage process went: the write's transaction aborts with the loss error, and the connection is
    // closed under the page without a close event.
    const raw = connections[0]
    const lost = new DOMException(message, 'UnknownError')
    const transaction = raw.transaction.bind(raw)
    raw.transaction = ((names: string | string[], mode?: IDBTransactionMode) => {
      const tx = transaction(names, mode)
      if (mode === 'readwrite') queueMicrotask(() => { Object.defineProperty(tx, 'error', { value: lost }); tx.abort(); raw.close() })
      return tx
    }) as IDBDatabase['transaction']
    const row = { accountId: account, id: 'a', kind: 'note', lane: 'notes', order: 1, dependsOn: [], payload: {}, state: 'queued', attempts: 0, rev: 0 } as OutboxItem
    await expect(storage.write(account, [row], [])).rejects.toBe(lost)
    expect(await storage.list(account)).toEqual([])
    expect(connections).toHaveLength(2)
  })
}
