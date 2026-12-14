import { IDBFactory } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'

/**
 * The phone came back from the background while WebKit's storage process was gone: the agent-watch store's first open
 * failed. That call fails (and says so); the next one opens the database, instead of a memory store kept for the page.
 */
it('a failed open fails that call, and the next call opens the database', async () => {
  vi.resetModules()
  const { getAgentWatchStore } = await import('../../../../apps/desktop/src/session/renderer/lib/remote-sessions/local-store')
  const factory = new IDBFactory()
  const open = factory.open.bind(factory)
  let opens = 0
  factory.open = (name: string, version?: number) => {
    opens += 1
    if (opens === 1) throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError')
    return open(name, version)
  }
  await expect(getAgentWatchStore(factory)).rejects.toThrow('server lost')
  const store = await getAgentWatchStore(factory)
  await store.put('meta', { key: 'k', savedAt: 1 })
  expect(opens).toBe(2)
  // It is the database, not a memory copy: another connection reads the row.
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = open('gugu.agentWatch.v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
  const row = await new Promise((resolve) => { const r = db.transaction('meta').objectStore('meta').get('k'); r.onsuccess = () => resolve(r.result) })
  db.close()
  expect(row).toEqual({ key: 'k', savedAt: 1 })
})
