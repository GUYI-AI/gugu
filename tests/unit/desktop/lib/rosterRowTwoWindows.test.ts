// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { createMemoryLocalSyncDb, openLocalSyncDb, type LocalImDbAdapter } from '../../../../apps/desktop/src/lib/localSyncDb'

// Q1320: every window of an account writes the same database (@@@roster-row-merge). A late row from one window does not
// lower the version another stored, nor empty its roster.
type Row = { chat_id: string; v?: number; seats?: unknown[]; owed?: number }
const seats = [{ user_id: 'me', role: 'owner', type: 'human', listen_mode: null, joined_seq: 0, last_read_seq: 0 }]
const full = (v: number, owed?: number): Row => ({ chat_id: 'g1', v, seats, ...(owed === undefined ? {} : { owed }) })
const only = (owed: number): Row => ({ chat_id: 'g1', owed })

describe('two windows on one database', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const row = (value: Row) => ({ type: 'put' as const, store: 'roster' as const, value: { accountId: 'me', id: 'g1', value } })

  it.each(['IndexedDB', 'memory'])('%s: a late row from the other window does not lower or empty what is stored', async (kind) => {
    let a: LocalImDbAdapter, b: LocalImDbAdapter
    if (kind === 'memory') a = b = createMemoryLocalSyncDb()
    else {
      vi.stubGlobal('IDBKeyRange', IDBKeyRange)
      const factory = new IDBFactory()
      a = await openLocalSyncDb(factory); b = await openLocalSyncDb(factory)
    }
    try {
      await a.commit([row(full(76))])
      await b.commit([row(only(75))])
      await b.commit([row(full(75))])
      await b.commit([row(only(76))])
      expect((await a.loadAccount('me')).roster.map(stored => stored.value)).toEqual([full(76)])
      await b.commit([row(only(77))])
      expect((await b.loadAccount('me')).roster.map(stored => stored.value)).toEqual([full(76, 77)])
    } finally { a.close(); b.close() }
  })
})
