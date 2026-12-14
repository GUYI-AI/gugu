// @@@idb-connection-lost - WebKit's storage process can go away under an open connection (iOS reclaims it while the
// app is in the background). The connection is dead from then on, and WebKit does not always deliver `close`: what the
// page sees is `transaction()` throwing InvalidStateError (the connection is closing), or a request or transaction
// failing with one of WebKit's two fixed loss errors (IDBError serverConnectionLostError, and the one
// WebIDBConnectionToServer::connectionToServerLost passes when the network process goes). Any of these ends the
// connection; other request errors (an expired transaction, a constraint, any other UnknownError) do not.
const SERVER_LOST = ['Connection to Indexed Database server lost. Refresh the page to try again',
  'An internal error was encountered in the Indexed Database server']
const isServerLost = (error: unknown) => error instanceof Error && error.name === 'UnknownError' && SERVER_LOST.includes(error.message)

// @@@idb-unreachable - Before WebKit 3c147a6502 (iOS 26.0–26.4) the page keeps the dead factory: every later open fails
// with the loss error until the page reloads. Two such opens in a row, from any of the page's databases, with no open
// succeeding between them, is that state; an open that succeeds ends it. Opens are counted in the order they finish. The
// page is told when it starts and when it ends; reloading is the person's call (their unsent text).
const UNREACHABLE_AFTER = 2
let lostOpens = 0
let unreachable = false
const listeners = new Set<(unreachable: boolean) => void>()
/** Told `true` when opening the page's databases keeps failing with the loss error, `false` when an open succeeds again. */
export function onStorageUnreachable(listener: (unreachable: boolean) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const tell = (now: boolean) => {
  if (unreachable === now) return
  unreachable = now
  for (const listener of [...listeners]) listener(now)
}
const opened = () => { lostOpens = 0; tell(false) }
const openFailed = (error: unknown) => {
  if (!isServerLost(error)) return
  lostOpens += 1
  if (lostOpens >= UNREACHABLE_AFTER) tell(true)
}

/** Own a reusable handle, including the browser's lost-connection lifecycle. */
export function createIndexedDbHandle(open: () => Promise<IDBDatabase>) {
  let current: { db: IDBDatabase; view: IDBDatabase } | null = null
  let opening: Promise<IDBDatabase> | null = null
  let disposed = false
  const disposedError = new Error('IndexedDB handle was closed by its owner')

  // A lost connection is not usable again. Only the next operation opens a new one; the interrupted operation keeps
  // its original failure and is not replayed (a write may have committed before the loss).
  const watch = (db: IDBDatabase): IDBDatabase => {
    const lost = () => { if (current?.db === db) current = null }
    db.addEventListener('close', lost)
    // Request errors and aborts reach the connection; WebKit also fires its own error at the connection on loss. Captured,
    // so the connection is dropped before the store's own handler rejects and its caller tries the next operation. An
    // aborting transaction fails its pending requests (AbortError) before its own abort event: their error events carry
    // the loss in the transaction's error.
    db.addEventListener('error', event => {
      const target = event.target as IDBRequest
      if (target === (db as unknown) || isServerLost(target.error) || isServerLost(target.transaction?.error)) lost()
    }, { capture: true })
    db.addEventListener('abort', event => { if (isServerLost((event.target as IDBTransaction).error)) lost() }, { capture: true })
    const transaction: IDBDatabase['transaction'] = (...args) => {
      try { return db.transaction(...args) } catch (error) {
        // The handle never hands out a connection in an upgrade, so InvalidStateError here means it is closing.
        if (error instanceof Error && error.name === 'InvalidStateError' || isServerLost(error)) lost()
        throw error
      }
    }
    return new Proxy(db, {
      get: (target, key) => {
        if (key === 'transaction') return transaction
        const value: unknown = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  return {
    get(): Promise<IDBDatabase> {
      if (disposed) return Promise.reject(disposedError)
      if (current) return Promise.resolve(current.view)
      if (!opening) {
        const attempt = open().then(db => {
          opened()
          if (disposed) { db.close(); throw disposedError }
          current = { db, view: watch(db) }
          return current.view
        }, (error: unknown) => { openFailed(error); throw error })
        opening = attempt
        const settled = () => { if (opening === attempt) opening = null }
        void attempt.then(settled, settled)
      }
      return opening
    },
    close() {
      disposed = true
      current?.db.close()
      current = null
    },
  }
}

export type IndexedDbHandle = ReturnType<typeof createIndexedDbHandle>

export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
    request.onsuccess = () => resolve(request.result)
  })
}

export function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
  })
}
