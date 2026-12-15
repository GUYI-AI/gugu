// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { freshLink } from '../../../../support/freshLink'
import { backend, goOffline, goOnline, logs, resetBackend, startAccount, wait } from './account'

/**
 * @@@told-again over the document's real connection (the account as the app puts it together, only the server is not): one
 * model for each way its changes are told, how often each is read, and when.
 */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { followConnection } = await import('../../../../../apps/desktop/src/lib/connection')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const { queryClient, replica } = await import('../../../../../apps/desktop/src/lib/replica')

const EVENTS = 'gugu:user:me:events'
const reads = { nothing: 0, log: 0, events: 0, here: 0 }
/** The same as the last time this was asked: what was read since. */
const readSince = (): typeof reads => { const now = { ...reads }; for (const key of Object.keys(reads) as Array<keyof typeof reads>) reads[key] = 0; return now }
/** A backend read, as the product's: none of its requests is answered without a network. */
const cloud = (key: keyof typeof reads) => async (): Promise<number> => {
  reads[key] += 1
  const reached = link.request()
  if (backend.offline) { reached('failed'); throw new Error('Failed to fetch') }
  reached('served')
  return backend.log
}
const models = {
  nothing: replica({ name: 'test-told-by-nothing', scope: 'account', keep: Infinity, read: cloud('nothing') }),
  log: replica({ name: 'test-told-by-log', scope: 'account', keep: Infinity, fresh: Infinity, toldBy: 'log', read: cloud('log') }),
  events: replica({ name: 'test-told-by-events', scope: 'account', keep: Infinity, fresh: Infinity, toldBy: 'events', read: cloud('events') }),
  here: replica({ name: 'test-told-by-this-computer', scope: 'account', keep: Infinity, networkMode: 'always', read: async () => { reads.here += 1; return 0 } }),
}
const each = Object.values(models)
const NONE = { nothing: 0, log: 0, events: 0, here: 0 }
const stale = () => each.map((model) => { const reading = model.peek(); return reading.state === 'value' ? reading.stale : reading.state })

let account: Awaited<ReturnType<typeof startAccount>>
let shown: Array<() => void> = []
const show = (): void => { shown = each.map(model => model.hold()) }
const hide = (): void => { for (const stop of shown.splice(0)) stop() }

beforeEach(async () => {
  resetBackend(); freshLink()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  followConnection()
  backend.server.add('g1', 'group')
  account = await startAccount(createMemoryLocalSyncDb())
  await wait(2_000)
  show()
  await wait(2_000)
  expect(readSince()).toEqual({ nothing: 1, log: 1, events: 1, here: 1 })
})
afterEach(async () => { hide(); await account.stop(); queryClient.clear(); await wait(2_000); vi.useRealTimers() })

it('one break and one return: what is on screen is read exactly once, unless the log tells its changes', async () => {
  goOffline()
  await wait(60_000)
  expect(link.state()).not.toBe('up')
  expect(readSince()).toEqual(NONE)
  goOnline()
  await wait(60_000)
  expect(link.state()).toBe('up')
  expect(readSince()).toEqual({ nothing: 1, log: 0, events: 1, here: 0 })
})

it('nobody looks at it: the return reads nothing and it is stale, unless the log tells its changes; shown again, the stale ones are read once', async () => {
  hide()
  goOffline()
  await wait(60_000)
  goOnline()
  await wait(60_000)
  expect(readSince()).toEqual(NONE)
  expect(stale().slice(0, 3)).toEqual([true, false, true])
  show()
  await wait(2_000)
  expect(readSince()).toMatchObject({ nothing: 1, log: 0, events: 1 })
  expect(stale().slice(1, 3)).toEqual([false, false])
})

it("only the account's own channel fell and stands again: what is told there is read once, nothing else", async () => {
  sockets.sockets.at(-1)!.fail(EVENTS)
  await wait(60_000)
  expect(readSince()).toEqual({ ...NONE, events: 1 })
})

it('nothing broke: the app left and come back to, and a number of the log, read nothing', async () => {
  link.appReturned()
  logs('friendship_changed', { change: 'alias', contact_user_id: 'ann', alias: 'Ann' })
  await wait(60_000)
  expect(readSince()).toEqual(NONE)
})

it('one whose changes the log tells could not be read: the return tries that one alone again, then the clock does', async () => {
  let refuses = true, tries = 0
  const other = replica({ name: 'test-log-refused-once', scope: 'account', keep: Infinity, fresh: Infinity, toldBy: 'log', read: async () => {
    tries += 1
    if (refuses) throw new Error('refused')
    return 'read'
  } })
  shown.push(other.hold())
  goOffline()
  await wait(60_000)
  readSince(); tries = 0
  goOnline()
  await wait(30_000)
  expect([readSince().log, tries > 0, other.peek().state]).toEqual([0, true, 'error'])
  // Its try at the return failed too: the clock tries it again, not only the next return.
  const atReturn = tries
  await wait(30_000)
  expect(tries).toBeGreaterThan(atReturn)
  expect(link.state()).toBe('up')
  refuses = false
  await wait(60_000)
  expect(other.peek()).toMatchObject({ state: 'value', value: 'read' })
  expect(readSince().log).toBe(0)
})
