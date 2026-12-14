import { vi } from 'vitest'
import type { AccountList } from '@/lib/sync/accountList'
import type { CellTable } from '@/lib/sync/cells'

// Keep the production account list, its cells, in-view checks and read writer. Only stand in for
// the disk and the network. Version 3 is the server's; the read made here is held separately.
const account = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  latest: 20, table: null! as CellTable, list: null! as AccountList, atEnd: (_id: string): boolean => false,
}))
vi.mock('@/lib/connection', async original => ({
  ...await original<object>(), listenAccount: () => () => {}, stands: () => true,
  listen(topic: string, event: string, receive: (payload: unknown, name: string) => void) {
    if (topic === 'chat:group' && event === '*') account.listeners.set(topic + '|message', payload => receive(payload, 'message'))
    return () => {}
  },
  onSettled: () => () => {}, onAnswered: () => () => {}, settled: () => false,
}))
vi.mock('@/lib/imRepository', async original => {
  const actual = await original<typeof import('@/lib/imRepository')>()
  const { createMemoryLocalSyncDb } = await import('@/lib/localSyncDb')
  return { ...actual, openImRepository: (id: string) => actual.openImRepository(id, { adapter: createMemoryLocalSyncDb() }) }
})
vi.mock('@/lib/sync/accountList', async original => {
  const actual = await original<typeof import('@/lib/sync/accountList')>()
  return { ...actual, createAccountList(at: Parameters<typeof actual.createAccountList>[0]) {
    account.atEnd = at.atEnd
    account.list = actual.createAccountList(at)
    return account.list
  } }
})
vi.mock('@/lib/sync/listRead', async original => {
  const actual = await original<typeof import('@/lib/sync/listRead')>()
  const { createClock } = await import('@/lib/connection/clock')
  return { ...actual, createListRead(at: Parameters<typeof actual.createListRead>[0]) {
    account.table = at.table
    const first = { message_id: 'm7', seq: 7 }
    const myList = async () => ({ complete: true, personal_state_observed_revision: '0', people: [], rows: [{
      id: 'group', kind: 'group', name: 'Group', status: 'active', created_at: '2026-11-19T08:00:00Z',
      list_v: '1', head_seq: account.latest, latest_seq: account.latest, first_unread: first,
      calls: account.latest === 20 ? 1 : 2, first_call: first, last_read_seq: first.seq - 1, version: 3,
      notification_level: 'all', settings_version: 0, native_personal_activity_revision: '0',
    }] })
    return actual.createListRead({ ...at, clock: createClock(() => true), server: { ...at.server, myList } })
  } }
})
export { account }
