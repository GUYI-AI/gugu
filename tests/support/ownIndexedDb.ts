import { vi } from 'vitest'

/**
 * Tells this test's IndexedDB work apart from everyone else's. The unit projects run files one after another in one
 * worker, and work a file left running (a store still reading after its last assertion) can land on the next file's
 * clock. A spy on a shared prototype (`IDBObjectStore.prototype.openCursor`) sees those calls too: it counted another
 * file's cursors as this file's, and a fault injected by name hit another file's store.
 *
 * Returns whether a database was opened through `factory`, the test's own. Spy on the prototype as before, and act only
 * when the call's database passes: `own(this.transaction.db)` for a store, `own(this.objectStore.transaction.db)` for an
 * index. The spy on `factory.open` is undone with the test's other mocks (`vi.restoreAllMocks`).
 */
export function ownDatabases(factory: IDBFactory): (db: IDBDatabase) => boolean {
  const opened = new WeakSet<IDBDatabase>()
  const open = factory.open
  vi.spyOn(factory, 'open').mockImplementation(function (this: IDBFactory, ...args: Parameters<IDBFactory['open']>) {
    const request = open.apply(this, args)
    // An upgrade's versionchange transaction runs before `success`; its calls are this test's too.
    for (const event of ['upgradeneeded', 'success']) request.addEventListener(event, () => opened.add(request.result))
    return request
  })
  return (db) => opened.has(db)
}
