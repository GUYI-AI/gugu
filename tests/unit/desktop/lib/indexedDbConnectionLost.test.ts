import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIndexedDbHandle } from '../../../../apps/desktop/src/lib/platform/indexedDbHandle'
import { openOutboxStorage } from '../../../../apps/desktop/src/lib/outbox/storage'
import { openLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { createLocalMessageStore } from '../../../../apps/desktop/src/lib/messages/localMessageStore'
import { widgetSnapshots } from '../../../../apps/desktop/src/lib/messages/widgetSnapshots'

/**
 * iOS reclaims WebKit's storage process while the app is in the background. Every connection open at that moment is
 * dead, and WebKit does not always deliver `close`. The operation that meets the dead connection fails with its own
 * error; the next one opens a new connection. Nothing is replayed.
 */
const serverLost = () => new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError')
const closing = () => new DOMException('The database connection is closing.', 'InvalidStateError')

/** A fake-indexeddb factory whose open connections can be made to die without a `close` event. */
function dyingFactory() {
  const factory = new IDBFactory()
  const open = factory.open.bind(factory)
  const connections: IDBDatabase[] = []
  let opens = 0
  factory.open = (name: string, version?: number) => {
    const request = open(name, version)
    request.addEventListener('success', () => { opens += 1; connections.push(request.result) })
    return request
  }
  return {
    factory,
    opens: () => opens,
    /** WebKit after its storage process went: the connection refuses every new transaction. */
    kill() { for (const db of connections.splice(0)) db.transaction = () => { throw closing() } },
  }
}

const stores: Array<[name: string, operate: (factory: IDBFactory) => Promise<() => Promise<unknown>>]> = [
  ['outbox', async (factory) => { const storage = openOutboxStorage(factory); return () => storage.list('me') }],
  ['local IM', async (factory) => { const db = await openLocalSyncDb(factory); return () => db.loadAccount('me') }],
  ['phone messages', async (factory) => { const store = createLocalMessageStore({ indexedDb: factory }); return () => store.clearAccount('me') }],
  ['widget snapshots', async (factory) => {
    // The page's one instance reads the window's factory at each open.
    vi.stubGlobal('window', { indexedDB: factory })
    await widgetSnapshots.setAccount('me')
    return () => widgetSnapshots.read('w', 'light', 320)
  }],
  ['agent watch', async (factory) => {
    vi.resetModules()
    const { getAgentWatchStore } = await import('../../../../apps/desktop/src/session/renderer/lib/remote-sessions/local-store')
    return async () => (await getAgentWatchStore(factory)).read('meta', 'k')
  }],
]

describe('a connection lost after it opened', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  for (const [name, operate] of stores) {
    it(`${name}: the operation that meets it fails, the next one opens a new connection`, async () => {
      const { factory, opens, kill } = dyingFactory()
      const operation = await operate(factory)
      await operation()
      const before = opens()
      kill()
      await expect(operation()).rejects.toThrow('The database connection is closing.')
      expect(opens()).toBe(before)
      await operation()
      expect(opens()).toBe(before + 1)
    })
  }
})

describe('the handle tells a lost connection from other failures', () => {
  function fakeDb() {
    const db = Object.assign(new EventTarget(), { close: vi.fn(), transaction: vi.fn(() => ({})) })
    return db as unknown as IDBDatabase & EventTarget & { transaction: ReturnType<typeof vi.fn> }
  }
  /** An error or abort event bubbling from a request or transaction whose error is `error`. */
  const bubbled = (db: EventTarget, type: 'error' | 'abort', error: DOMException) => {
    const source = Object.assign(new EventTarget(), { error })
    source.addEventListener(type, () => db.dispatchEvent(Object.defineProperty(new Event(type), 'target', { value: source })), { once: true })
    source.dispatchEvent(new Event(type))
  }
  const handleOver = () => {
    const dbs = [fakeDb(), fakeDb()]
    const open = vi.fn().mockResolvedValueOnce(dbs[0]).mockResolvedValueOnce(dbs[1])
    return { dbs, open, handle: createIndexedDbHandle(open) }
  }

  it('a transaction that throws InvalidStateError ends the connection and keeps its error', async () => {
    const { dbs, open, handle } = handleOver()
    dbs[0].transaction.mockImplementation(() => { throw closing() })
    await expect(handle.get().then(db => db.transaction('s'))).rejects.toThrow('closing')
    await handle.get()
    expect(open).toHaveBeenCalledTimes(2)
  })

  // WebKit's two fixed loss errors: the server connection lost, and the network process gone.
  const losses = [serverLost(), new DOMException('An internal error was encountered in the Indexed Database server', 'UnknownError')]
  it.each(losses.flatMap(error => (['error', 'abort'] as const).map(type => [type, error.message, error] as const)))(
    'a request or transaction %s with "%s" ends the connection', async (type, _message, error) => {
      const { dbs, open, handle } = handleOver()
      await handle.get()
      bubbled(dbs[0], type, error)
      await handle.get()
      expect(open).toHaveBeenCalledTimes(2)
    })

  it.each(losses.map(error => [error.message, error] as const))(
    'a request failed by its transaction aborting with "%s" ends the connection', async (_message, error) => {
      const { dbs, open, handle } = handleOver()
      await handle.get()
      // The pending request's own error is AbortError; the loss is on its transaction, whose abort event comes later.
      const request = Object.assign(new EventTarget(), { error: new DOMException('aborted', 'AbortError'), transaction: { error } })
      dbs[0].dispatchEvent(Object.defineProperty(new Event('error'), 'target', { value: request }))
      await handle.get()
      expect(open).toHaveBeenCalledTimes(2)
    })

  it('WebKit\'s own error at the connection ends it, without a close', async () => {
    const { dbs, open, handle } = handleOver()
    await handle.get()
    dbs[0].dispatchEvent(new Event('error'))
    await handle.get()
    expect(open).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an expired transaction', new DOMException('The transaction is inactive or finished.', 'TransactionInactiveError')],
    ['a constraint', new DOMException('Key already exists in the object store.', 'ConstraintError')],
    ['another UnknownError', new DOMException('Disk I/O error', 'UnknownError')],
  ])('%s keeps the connection', async (_name, error) => {
    const { dbs, open, handle } = handleOver()
    await handle.get()
    bubbled(dbs[0], 'error', error)
    bubbled(dbs[0], 'abort', error)
    await handle.get()
    expect(open).toHaveBeenCalledTimes(1)
  })
})
