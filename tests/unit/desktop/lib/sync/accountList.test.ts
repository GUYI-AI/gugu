// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSocket, server as sockets } from '../../../../support/realtimeServer'
import { IDBFactory, IDBObjectStore as FakeObjectStore, IDBKeyRange } from 'fake-indexeddb'
import { olderDatabase, olderRow } from './olderBuild'
import { asked, backend, counts, goOffline, goOnline, logs, push, pushOpen, resetBackend, startAccount, wait } from './account'
import { PAGE, PAGES } from '../../../../../apps/desktop/src/lib/account/accountLog'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb, openLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { lookAtRosters, heldRoster, rosterCell, rosterVersion } = await import('../../../../../apps/desktop/src/lib/rosterChanges')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const { imSelectors } = await import('../../../../../apps/desktop/src/lib/imRepository')
const { subscribeChatRemovals } = await import('../../../../../apps/desktop/src/lib/chatRemovalBridge')
const { announceRoomChange, lineShown } = await import('../../../../../apps/desktop/src/lib/roomChanges')
const { listen, listenAccount } = await import('../../../../../apps/desktop/src/lib/connection')
const { ownedAgents } = await import('../../../../../apps/desktop/src/lib/ownedAgents')

type Account = Awaited<ReturnType<typeof startAccount>>
let disk: Awaited<ReturnType<typeof openLocalSyncDb>>
let at: Account | null = null
const start = async (): Promise<Account> => { at = await startAccount(disk); return at }

async function drainBeforeClosingSuppliedDisk(account: Account): Promise<void> {
  account.account.stop()
  // This fixture owns disk. Wait behind all submitted writes before closing that connection.
  await account.repository.transaction(() => undefined)
  account.repository.close()
  if (at === account) at = null
}

beforeEach(() => {
  resetBackend()
  disk = createMemoryLocalSyncDb()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  const { server } = backend
  server.add('dm1', 'dm'); server.add('g1', 'group'); server.add('g1/a', 'topic', 'g1'); server.add('g2', 'group')
})
afterEach(async () => { await at?.stop(); at = null; await wait(2_000); vi.useRealTimers() })

const joins = () => sockets.sockets.at(-1)!.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.topic).sort()

describe('what a start, a break and a push read', () => {
  it('a first start: drawn after the first answer; the list twice, the log no page, each channel joined once', async () => {
    const account = await start()
    expect(account.rows()).toEqual([])
    await wait(1_000)
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2'])
    expect(counts()).toEqual({ my_list: 2 })
    expect(joins()).toEqual(['chat:g1:head', 'chat:g2:head', 'gugu:user:me:events', 'user:me'])
    expect(account.loads.at(-1)).toEqual({ read: true, state: 'idle' })
  })

  it.each(['restart', 'reconnect'])('%s: a refused group retry does not delay reconciliation after every first answer', async (mode) => {
    const account = await start()
    await wait()
    if (mode === 'restart') await account.stop()
    else goOffline()
    asked.length = 0
    const reads = () => asked.filter(call => call.name === 'my_list').map(call => call.ids)
    sockets.refused.add('chat:g1:head')
    // g1 is refused at once, then its retry stays out past the first answer of g2.
    const send = FakeSocket.prototype.send
    let attempts = 0
    const replies = vi.spyOn(FakeSocket.prototype, 'send').mockImplementation(function (this: FakeSocket, data) {
      const [, , topic, event] = JSON.parse(data)
      const latency = sockets.latency
      if (event === 'phx_join' && (topic === 'realtime:chat:g2:head' || (topic === 'realtime:chat:g1:head' && ++attempts > 1))) sockets.latency = 2_000
      try { send.call(this, data) } finally { sockets.latency = latency }
    })
    try {
      if (mode === 'restart') await start()
      else { goOnline(); link.os(true) }
      await wait(1_500)
      expect(attempts).toBe(2)
      expect(reads()).toEqual([null])
      await wait(1_000) // g2: the last first answer. The retry of g1 is still out.
      expect(reads()).toEqual([null, null])
      await wait(1_000)
      expect(reads()).toEqual([null, null])
      // The reconciling read went before g1 stood: once a retry of it stands, it is still read, by id.
      sockets.refused.delete('chat:g1:head')
      await wait(40_000)
      expect(sockets.sockets.at(-1)!.joined('chat:g1:head')).toBe(true)
      expect(reads().slice(2).some(ids => ids?.includes('g1'))).toBe(true)
    } finally { replies.mockRestore() }
  })

  it('discards only the damaged row, restores it from my_list and opens the repaired copy offline', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    disk = await openLocalSyncDb(factory)
    try {
      backend.server.message('dm1', 'peer-of-dm1', true)
      const first = await start()
      await wait(1_000)
      const original = first.row('dm1')
      expect(original).toMatchObject({ last_message_preview: 'm0' })
      await drainBeforeClosingSuppliedDisk(first)
      await disk.commit([{ type: 'put', store: 'chat', value: { accountId: 'me', id: 'dm1', value: null } }])
      disk.close()
      disk = await openLocalSyncDb(factory)
      const commits = vi.spyOn(disk, 'commit')
      counts()
      const repaired = await start()
      expect(repaired.names()).toEqual(['g1', 'g1/a', 'g2'])
      expect(commits.mock.calls.filter(([ops]) => ops.some(op => op.type === 'delete'))).toEqual([[[{ type: 'delete', store: 'chat', key: ['me', 'dm1'] }], 3]])
      await wait(1_000)
      expect(counts().my_list).toBeGreaterThan(0)
      expect(repaired.row('dm1')).toEqual(original)
      goOffline()
      await drainBeforeClosingSuppliedDisk(repaired)
      disk.close()
      disk = await openLocalSyncDb(factory)
      const after = vi.spyOn(disk, 'commit')
      const reopened = await start()
      expect(reopened.names()).toEqual(first.names())
      expect(reopened.row('dm1')).toEqual(original)
      expect(after.mock.calls.flatMap(([ops]) => ops).filter(op => op.type === 'delete')).toEqual([])
    } finally {
      try { if (at) await drainBeforeClosingSuppliedDisk(at) } finally { disk.close(); vi.unstubAllGlobals() }
    }
  })

  it('started again: what was stored is drawn before anything is answered', async () => {
    await start()
    await wait(1_000)
    await at!.stop()
    backend.held = []
    const account = await start()
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2'])
    expect(account.loads.at(-1)).toEqual({ read: true, state: 'idle' })
  })

  it('started again without a network: my own names for people and groups are still the ones drawn', async () => {
    await start()
    await wait(1_000)
    backend.log = 0
    logs('friendship_changed', { change: 'alias', contact_user_id: 'peer-of-dm1', alias: 'Bee' })
    logs('chat_meta_changed', { chat_id: 'g2', change: 'alias', alias: 'Two' })
    await wait(1_000)
    goOffline()
    await at!.stop()
    const account = await start()
    expect([account.row('dm1')?.peer_alias, account.row('g2')?.alias]).toEqual(['Bee', 'Two'])
  })

  it('upgraded from an older build without a network: its list is there; the first whole answer brings what is so now', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    const older = [olderRow('dm1', { kind: 'dm', name: '', peer_user_id: 'peer-of-dm1', peer_alias: 'Bee' }), olderRow('g1', { next_message_seq: 9, last_read_seq: 8 }), olderRow('left-since')]
    await olderDatabase(factory, 2, { chat: older.map(value => ({ accountId: 'me', id: value.id, value })) })
    disk = await openLocalSyncDb(factory)
    backend.server.message('g1', 'ann', true)
    backend.offline = true; sockets.reachable = 'refuses'
    const account = await start()
    expect(account.names()).toEqual(['dm1', 'g1', 'left-since'])
    expect(account.row('dm1')).toMatchObject({ peer_alias: 'Bee', last_message_preview: 'stored words' })
    expect(account.loads.at(-1)).toEqual({ read: true, state: 'idle' })
    goOnline()
    await wait(60_000)
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2'])
    expect(account.row('g1')).toMatchObject({ calls: 1, last_message_preview: 'm0', next_message_seq: 2 })
    vi.unstubAllGlobals()
  })

  it('a message, a pin, a name: no read, and the list shows it', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    push(backend.server.message('g1', 'ann', true))
    push(backend.server.settings('g2', { pinned: true }))
    push(backend.server.rename('g2', 'two'))
    await wait()
    expect(account.row('g1')).toMatchObject({ calls: 1, last_message_preview: 'm0' })
    expect(account.row('g2')).toMatchObject({ is_pinned: true, name: 'two' })
    expect(counts()).toEqual({})
  })

  it('Q880: a whisper calling me pushed after a later ordinary message is still announced, and counted', async () => {
    const { subscribeMessageArrivals } = await import('../../../../../apps/desktop/src/lib/messageArrivals')
    const arrived: string[] = []
    const stop = subscribeMessageArrivals((_viewer, arrivals) => arrived.push(...arrivals.map(a => `${a.chat_id}#${a.seq}`)))
    const account = await start()
    await wait(1_000)
    const call = backend.server.message('g1', 'ann', false, true), ordinary = backend.server.message('g1', 'ann', false)
    push(ordinary)
    push(call)
    await wait()
    const seqOf = (sent: typeof call) => (sent[0]!.payload.seq ?? (sent[0]!.payload.row as { seq: number }).seq) as number
    expect(seqOf(call)).toBeLessThan(seqOf(ordinary))
    expect(arrived).toEqual([`g1#${seqOf(ordinary)}`, `g1#${seqOf(call)}`])
    expect(account.row('g1')).toMatchObject({ calls: 1 })
    stop()
  })

  it('an App package reads each message once: a push said twice is one arrival, one said late still arrives', async () => {
    const { subscribeMessageArrivals } = await import('../../../../../apps/desktop/src/lib/messageArrivals')
    const arrived: string[] = []
    const stop = subscribeMessageArrivals((_viewer, arrivals) => arrived.push(...arrivals.map(a => a.id)))
    await start()
    await wait(1_000)
    const first = backend.server.message('g1', 'ann', true), second = backend.server.message('g1', 'ann', true)
    push(second)
    push(second)
    push(first)
    push(first)
    await wait()
    expect(arrived).toEqual([second[0]!.payload.message_id, first[0]!.payload.message_id])
    stop()
  })

  // The list's second answer reads no page the first had read: 3 rows are one page, 900 two (PAGE 500). More than PAGES
  // pages: PAGES of them, then the list a third time (@@@jump), on from where it stands. The first row, a rename said in
  // the break, reaches the list's own reader of the log in every case: that person is read again by id.
  it.each([[60_000, 3, 1, 2], [60_000, 900, 2, 2], [3_600_000, 900, 2, 2], [60_000, PAGE * PAGES + 10, PAGES, 3]])('a break of %i ms with messages lost and %i rows logged: %i pages of the log from where it was, the list %i times, one join per channel, nothing missing', async (length, rows, pages, lists) => {
    const account = await start()
    await wait(1_000)
    counts()
    goOffline()
    backend.server.message('g1', 'ann', true)
    backend.server.message('dm1', 'peer-of-dm1', false)
    backend.logged[0] = { event: 'agent_changed', payload: { agent_user_id: 'peer-of-dm1' } }
    backend.log = rows
    await wait(length)
    counts() // what a wait without a network asked for is not the return's
    goOnline()
    await wait(12_000)
    expect(account.row('g1')).toMatchObject({ calls: 1 })
    expect(account.row('dm1')).toMatchObject({ calls: 1 })
    expect(asked.filter(({ name }) => name === 'users').map(({ ids }) => ids)).toEqual([['peer-of-dm1']])
    expect(counts()).toEqual({ my_list: lists, sync_since: pages, users: 1 })
    expect(joins()).toEqual(['chat:g1:head', 'chat:g2:head', 'gugu:user:me:events', 'user:me'])
  })

  // @@@floor through the real list read: a jump's ask for my list joins the return's read that is out; its old answer
  // asks again once that read is over (the clock), and a still older answer arriving later cannot take the log back.
  it('back, the return\'s list reads held at an old number while the log is caught up past PAGES: the old answers are not taken, my list is read once more, and the log goes on', async () => {
    const account = await start()
    await wait(1_000)
    goOffline()
    await wait(60_000)
    const holds: Array<() => void> = []
    backend.held = holds
    goOnline()
    await wait(15_000)
    expect(holds.length).toBeGreaterThan(0) // the return's list read, out as of 0
    counts()
    backend.log = PAGE * PAGES + 11
    push([{ channel: 'gugu:user:me:events', event: 'im_revision_advanced', payload: { revision: String(backend.log) } }])
    await wait(5_000)
    expect(counts()).toEqual({ sync_since: PAGES }) // the jump joined the read that is out
    backend.held = null
    holds.pop()!() // only the newest old answer
    await wait(5_000)
    expect(counts()).toMatchObject({ my_list: 1 })
    logs('chat_meta_changed', { chat_id: 'g2', change: 'alias', alias: 'Two' })
    await wait(5_000)
    expect(counts()).toMatchObject({ sync_since: 1 })
    expect(account.row('g2')).toMatchObject({ alias: 'Two' })
    for (const hold of holds.splice(0)) hold() // older old answers, later still
    await wait(5_000)
    logs('chat_meta_changed', { chat_id: 'g2', change: 'alias', alias: 'Second' })
    await wait(5_000)
    expect(counts()).toMatchObject({ sync_since: 1 })
    expect(account.row('g2')).toMatchObject({ alias: 'Second' })
  })

  it('one group\'s channel falls and stands again: that group and its topics, in one read', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    sockets.sockets.at(-1)!.fail('chat:g1:head')
    backend.server.message('g1', 'ann', true) // lost
    asked.length = 0
    await wait(5_000)
    expect(account.row('g1')).toMatchObject({ calls: 1 })
    expect(asked.map(({ name, ids }) => [name, [...ids ?? []].sort()])).toEqual([['my_list', ['g1', 'g1/a']]])
  })

  /** Back, with the whole read out and the joins not answered. */
  async function wholeReadOut(): Promise<void> {
    await start()
    await wait(1_000)
    goOffline()
    await wait(60_000)
    counts()
    Object.assign(backend, { held: [] })
    sockets.mute = true
    goOnline()
    await wait(15_000)
    expect(counts()).toMatchObject({ my_list: 1 })
  }
  it.each<[string, () => void | Promise<void>]>([
    ['the person comes back to the app', () => link.appReturned()],
    ['another request is answered', () => link.request()('served')],
    ['the link breaks and comes back twice', () => { for (let n = 0; n < 2; n += 1) { link.os(false); link.os(true) } }],
  ])('the whole list is being read and %s: no second read', async (_what, happens) => {
    await wholeReadOut()
    await happens()
    await wait(3_000)
    expect(counts().my_list).toBeUndefined()
  })

  it('the whole list is being read and the channels stand: the one read after the joins, and no more when the first is answered late', async () => {
    await wholeReadOut()
    sockets.mute = false
    await wait(20_000)
    expect(counts()).toMatchObject({ my_list: 1 })
    sockets.sockets.at(-1)!.fail('chat:g1:head') // and one falls alone: read by id once the whole list is there
    await wait(5_000)
    expect(counts().my_list).toBeUndefined()
    const { held } = backend
    backend.held = null
    for (const answer of held!) answer()
    await wait(60_000)
    expect(asked.splice(0).filter(({ name }) => name === 'my_list').map(({ ids }) => [...ids ?? []].sort())).toEqual([['g1', 'g1/a']])
  })
})

describe('the account log', () => {
  it('a name of mine for somebody: one page, no read of the list, and the list draws it', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    logs('friendship_changed', { change: 'alias', contact_user_id: 'peer-of-dm1', alias: 'Bee' })
    await wait()
    expect(account.row('dm1')).toMatchObject({ peer_alias: 'Bee' })
    expect(counts()).toEqual({ sync_since: 1 })
  })

  it('its own topic falls alone and stands again: one page, and what was said meanwhile is heard', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    sockets.sockets.at(-1)!.fail('gugu:user:me:events')
    backend.logged.push({ event: 'chat_meta_changed', payload: { chat_id: 'g2', change: 'alias', alias: 'Two' } })
    backend.log = 1
    await wait(5_000)
    expect(account.row('g2')).toMatchObject({ alias: 'Two' })
    expect(counts()).toEqual({ sync_since: 1 })
  })
})

// @@@owned-agents-changed: the main process keeps my agents' names for their tasks and follows no channel of its own.
describe('my agents changed, as the account log says', () => {
  const told: unknown[][] = []
  beforeEach(() => {
    told.length = 0
    Object.assign(window, { electronAPI: { invoke: async (...args: unknown[]) => { if (args[0] !== 'log:write') told.push(args) }, eventOn: () => () => undefined } })
  })
  afterEach(async () => { Reflect.deleteProperty(window, 'electronAPI'); await ownedAgents.reset() })

  it('my list read whole (a start, a return, too far behind): what the log said meanwhile is told, once', async () => {
    await start(); await wait(1_000)
    expect(told).toEqual([['sessionpage:owned-agents-changed']])
  })

  it('one of mine renamed: this computer\'s tasks are told once for the batch', async () => {
    backend.myAgents.add('bot')
    backend.people.set('bot', '数字核对')
    await start(); await wait(1_000)
    ownedAgents.at().set(['bot']) // My agents, as drawn
    told.length = 0
    logs('agent_changed', { agent_user_id: 'bot' })
    await wait(1_000)
    expect(told).toEqual([['sessionpage:owned-agents-changed']])
  })

  it('keeps an owned rename separate from an unrelated removal in the same batch', async () => {
    backend.myAgents.add('bot')
    backend.people.set('bot', 'Renamed')
    await start(); await wait(1_000)
    ownedAgents.at().set(['bot'])
    told.length = 0
    logs('agent_changed', { agent_user_id: 'bot' })
    logs('agent_changed', { agent_user_id: 'other', removed_at: '2026-12-01T00:00:00Z' })
    await wait(1_000)
    expect(told).toEqual([['sessionpage:owned-agents-changed']])
  })

  it('tells this host about a confirmed removal of an owned agent', async () => {
    backend.myAgents.add('bot')
    backend.people.set('bot', 'Agent')
    await start(); await wait(1_000)
    ownedAgents.at().set(['bot'])
    told.length = 0
    logs('agent_changed', { agent_user_id: 'bot', removed_at: '2026-12-01T00:00:00Z' })
    await wait(1_000)
    expect(told).toEqual([['sessionpage:owned-agents-changed', 'removed']])
  })

  it('somebody else\'s renamed: nothing is told', async () => {
    backend.people.set('bob', 'Robert')
    await start(); await wait(1_000)
    ownedAgents.at().set(['bot'])
    told.length = 0
    logs('agent_changed', { agent_user_id: 'bob' })
    await wait(1_000)
    expect(told).toEqual([])
  })

  it('one of mine not held yet (just made elsewhere) renamed: told once its read says it is mine; another\'s, never', async () => {
    backend.myAgents.add('bot')
    backend.people.set('bot', '数字核对'); backend.people.set('bob', 'Robert')
    await start(); await wait(1_000)
    ownedAgents.at().set([]) // My agents listed, neither held
    told.length = 0
    logs('agent_changed', { agent_user_id: 'bob' })
    await wait(1_000)
    expect(told).toEqual([])
    logs('agent_changed', { agent_user_id: 'bot' })
    await wait(1_000)
    expect(told).toEqual([['sessionpage:owned-agents-changed']])
  })
})

describe('a phone told by a push', () => {
  it('asks for what the log has said since: one page, and nothing of the list', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    backend.logged.push({ event: 'chat_meta_changed', payload: { chat_id: 'g2', change: 'alias', alias: 'Two' } })
    backend.log = 1
    window.dispatchEvent(new Event('gugu:ios-push-reconcile'))
    await wait()
    expect(account.row('g2')).toMatchObject({ alias: 'Two' })
    expect(counts()).toEqual({ sync_since: 1 })
  })
})

it('a late listener catches up once on the same account channel, which leaves only after both are gone', async () => {
  const topic = 'gugu:user:me:events'
  const first = vi.fn(), late = vi.fn(), ready = vi.fn(), caughtUp = vi.fn()
  const keep = listen('chat:g1', '*', () => undefined)
  const stop = listenAccount('me', 'message_created', first, ready)
  let remove: (() => void) | undefined
  try {
    await wait(1_000)
    const socket = sockets.sockets.at(-1)!
    const events = () => socket.frames.filter(frame => frame.topic === topic).map(frame => frame.event)
    expect(ready).toHaveBeenCalledExactlyOnceWith(false)
    remove = listenAccount('me', 'group_collab_changed', late, caughtUp)
    await wait()
    expect(ready).toHaveBeenCalledTimes(1)
    expect(caughtUp).toHaveBeenCalledExactlyOnceWith(false)
    socket.push(topic, 'message_created', { id: 'm' })
    expect(first).toHaveBeenCalledTimes(1)
    expect(first.mock.calls[0]![0]).toEqual({ id: 'm' })
    expect(late).not.toHaveBeenCalled()
    stop()
    await wait()
    expect(events()).toEqual(['phx_join'])
    socket.push(topic, 'message_created', { id: 'gone' })
    socket.push(topic, 'group_collab_changed', { chat_id: 'g' })
    expect(first).toHaveBeenCalledTimes(1)
    expect(late).toHaveBeenCalledTimes(1)
    expect(late.mock.calls[0]![0]).toEqual({ chat_id: 'g' })
    remove()
    await wait()
    expect(events()).toEqual(['phx_join', 'phx_leave'])
  } finally { stop(); remove?.(); keep() }
})

describe('a last message that quotes another', () => {
  it('is drawn in the words of the quote, not as the link it was written with', async () => {
    const account = await start()
    await wait(1_000)
    const [chat, message] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
    const said = backend.server.message('g1', 'ann', false)
    const preview = said[0]!.payload.preview as Record<string, unknown>
    Object.assign(preview, { preview: 'as the server wrote it', preview_source: `gugu-chat://${chat}/${message}\n\nlook at this` })
    push(said)
    await vi.waitFor(async () => { await wait(); expect(account.row('g1')?.last_message_preview).toContain('look at this') })
    expect(account.row('g1')?.last_message_preview).not.toContain('gugu-chat://')
  })
})

describe('who sits in a room', () => {
  const seats = (v: number, ...ids: string[]) => backend.rosters.set('g1', { v, seats: ids.map(id => [id, 'member', 'human', null]) })
  // @@@roster-floor: every open of a conversation must answer at least the roster version the account has of it.
  it('the account\'s roster version moves with a head event while no line is open, and a stored read survives a new start', async () => {
    seats(1, 'me', 'ann')
    await start(); await wait(1_000)
    const stop = lookAtRosters(['g1'])
    try {
      await rosterCell('me', 'g1')
      expect(rosterVersion('me', 'g1')).toBe(1)
      push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v: 2, seats: [{ user_id: 'bob', type: 'human', left: false, role: 'member', listen_mode: null, last_read_seq: 0, joined_seq: 1, joined_at: '2026-12-13T05:00:09+00:00' }] } }])
      await wait(500)
      expect(rosterVersion('me', 'g1')).toBe(2) // applied from the head channel, no line open
      push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v: 4 } }])
      await wait(200)
      expect(rosterVersion('me', 'g1')).toBe(4) // announced, not read yet: still owed by any open
    } finally { stop() }
    await at!.stop(); at = null
    await start(); await wait(1_000)
    expect(rosterVersion('me', 'g1')).toBe(4) // the stored roster, and the version owed past it
  })

  // @@@people-said: a seat event's person fills a cell nobody holds; one held who looks other in an event is read by id and
  // left as drawn until then, so a late event cannot bring an old row back.
  describe('people a seat event brings', () => {
    const identity = (id: string) => imSelectors.identitiesById(at!.repository.snapshot())[id]
    const seat = (v: number, person: object, extra: object = {}) => push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v, seats: [{ user_id: 'bob',
      type: 'agent', left: false, role: 'member', listen_mode: null, last_read_seq: 0, joined_seq: 1, joined_at: '2026-12-13T05:00:09+00:00', person, ...extra }] } }])
    async function seated(): Promise<() => void> {
      seats(1, 'me', 'ann')
      backend.people.set('bob', 'Codex 1')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1'])
      await rosterCell('me', 'g1')
      counts()
      seat(2, { display_name: 'Codex 1', avatar: null })
      await wait(1_000)
      expect(identity('bob')).toMatchObject({ display_name: 'Codex 1', avatar: null })
      expect(counts()).toEqual({}) // new here: drawn from the event, nothing read
      return stop
    }

    it('one held renames and only a seat event says so: read by id, then drawn with the new name and face', async () => {
      const stop = await seated()
      try {
        backend.people.set('bob', 'tim'); backend.avatars.set('bob', '/tim.png')
        seat(3, { display_name: 'tim', avatar: '/tim.png' }, { role: 'admin' })
        await wait(1_000)
        expect(counts()).toEqual({ users: 1 }) // read by id once
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
      } finally { stop() }
    })

    it('a late seat event with the row from before a rename: read again, the new name and face stay', async () => {
      const stop = await seated()
      try {
        backend.people.set('bob', 'tim'); backend.avatars.set('bob', '/tim.png')
        logs('agent_changed', { agent_user_id: 'bob' })
        await wait(1_000)
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
        seat(3, { display_name: 'Codex 1', avatar: null }, { role: 'admin' }) // late: its person was read before the rename
        await wait(12_000)
        expect(rosterVersion('me', 'g1')).toBe(3)
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
      } finally { stop() }
    })

    it('a read under way when a seat event says what is held: its other answer is read again, not kept', async () => {
      const stop = await seated()
      const gate = Promise.withResolvers<void>()
      try {
        backend.people.set('bob', 'tim'); backend.avatars.set('bob', '/tim.png')
        backend.peopleGate = gate.promise
        seat(3, { display_name: 'tim', avatar: '/tim.png' }, { role: 'admin' }) // read by id: the server says tim
        await wait(1_000)
        backend.people.set('bob', 'Codex 1'); backend.avatars.delete('bob') // named back
        seat(4, { display_name: 'Codex 1', avatar: null }) // says what is held
        await wait(1_000)
        backend.peopleGate = null; gate.resolve()
        await wait(1_000)
        expect(counts()).toEqual({ users: 2 })
        expect(identity('bob')).toMatchObject({ display_name: 'Codex 1', avatar: null })
      } finally { gate.resolve(); stop() }
    })
  })

  describe('an answer asked before a seat event lands while the read it started is under way', () => {
    const identity = (id: string) => imSelectors.identitiesById(at!.repository.snapshot())[id]
    it.each([
      ['answers for the person: it settles the event, nothing more is read', false, 2],
      ['answers without the person: read once more', true, 3],
    ])('the read the event started %s', async (_, unanswered, reads) => {
      seats(1, 'me', 'ann')
      backend.people.set('bob', 'Codex 1')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1'])
      await rosterCell('me', 'g1')
      const seat = (v: number, display_name: string, avatar: string | null) => push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v, seats: [{ user_id: 'bob',
        type: 'agent', left: false, role: 'member', listen_mode: null, last_read_seq: 0, joined_seq: 1, joined_at: '2026-12-13T05:00:09+00:00', person: { display_name, avatar } }] } }])
      seat(2, 'Codex 1', null)
      await wait(1_000)
      counts()
      const gate = Promise.withResolvers<void>()
      try {
        backend.peopleGate = gate.promise
        const { readPeopleInto } = await import('../../../../../apps/desktop/src/lib/account/readPeopleInto')
        const early = readPeopleInto(at!.repository, ['bob']) // the server says Codex 1
        await wait(200)
        backend.people.set('bob', 'tim'); backend.avatars.set('bob', '/tim.png')
        if (unanswered) backend.unread.add('bob')
        seat(3, 'tim', '/tim.png') // held and other: read by id, asked after it
        await wait(1_000)
        backend.unread.delete('bob')
        backend.peopleGate = null; gate.resolve(); await early
        await wait(1_000)
        expect(counts()).toEqual({ users: reads })
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
      } finally { gate.resolve(); stop() }
    })
  })

  describe('people a seat event brings that I do not hold', () => {
    const identity = (id: string) => imSelectors.identitiesById(at!.repository.snapshot())[id]
    async function looking(): Promise<() => void> {
      seats(1, 'me', 'ann')
      backend.people.set('bob', 'tim'); backend.avatars.set('bob', '/tim.png') // renamed: the seat event below is from before
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1'])
      await rosterCell('me', 'g1')
      expect(identity('bob')).toBeUndefined()
      counts()
      return stop
    }
    const seatOld = () => push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v: 2, seats: [{ user_id: 'bob', type: 'agent', left: false,
      role: 'member', listen_mode: null, last_read_seq: 0, joined_seq: 1, joined_at: '2026-12-13T05:00:09+00:00', person: { display_name: 'Codex 1', avatar: null } }] } }])

    it('ranked when it came, not when its write ran: a read asked after it wins though the write waited', async () => {
      const stop = await looking()
      const block = Promise.withResolvers<void>()
      try {
        const busy = at!.repository.transaction(() => block.promise) // an unrelated write is slow
        seatOld()
        await wait(200)
        const { readPeopleInto } = await import('../../../../../apps/desktop/src/lib/account/readPeopleInto')
        const read = readPeopleInto(at!.repository, ['bob'])
        await wait(200)
        block.resolve(); await busy; await read
        await wait(1_000)
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
      } finally { block.resolve(); stop() }
    })

    it('a read asked before it, answered after it: the two disagree, so the person is read again', async () => {
      const stop = await looking()
      const gate = Promise.withResolvers<void>()
      try {
        backend.peopleGate = gate.promise
        const { readPeopleInto } = await import('../../../../../apps/desktop/src/lib/account/readPeopleInto')
        const read = readPeopleInto(at!.repository, ['bob']) // the server says tim
        await wait(200)
        seatOld()
        await wait(1_000)
        expect(identity('bob')).toMatchObject({ display_name: 'Codex 1' })
        backend.peopleGate = null; gate.resolve(); await read
        await wait(1_000)
        expect(counts()).toEqual({ users: 2 })
        expect(identity('bob')).toMatchObject({ display_name: 'tim', avatar: '/tim.png' })
      } finally { gate.resolve(); stop() }
    })
  })

  describe('the account\'s roster version never goes down (@@@roster-floor-kept)', () => {
    const restart = async (): Promise<void> => { await at!.stop(); at = null; await start(); await wait(1_000) }
    const heard = async (v: number): Promise<void> => { push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v } }]); await wait(200) }
    const stored = () => at!.repository.snapshot().roster.find(row => row.id === 'g1')?.value
    /** The next list_rosters is answered as the server had it when asked, once `answer` is called. */
    async function readOut(): Promise<{ answer: () => Promise<void> }> {
      const { chatDb } = await import('../../../../../apps/desktop/src/lib/supabase')
      const rpc = chatDb.rpc.bind(chatDb)
      let go = () => {}, asked = false
      const gate = new Promise<void>(resolve => { go = resolve })
      const spy = vi.spyOn(chatDb, 'rpc').mockImplementation((async (name: string, args: Record<string, unknown>) => {
        const answer = await rpc(name as never, args as never)
        if (name === 'list_rosters' && !asked) { asked = true; await gate }
        return answer
      }) as never)
      const stop = lookAtRosters(['g1'])
      await vi.waitFor(() => expect(asked).toBe(true))
      return { answer: async () => { go(); await wait(500); stop(); spy.mockRestore() } }
    }

    it('a room never read: a version heard without seats survives a new start, with no seats made up', async () => {
      seats(75, 'me', 'ann')
      await start(); await wait(1_000)
      await heard(76)
      await restart()
      expect(rosterVersion('me', 'g1')).toBe(76)
      expect(heldRoster('me', 'g1')).toBeUndefined()
    })

    it.each(['first', 'held'] as const)('a %s read out as of 75 when 76 is heard: 76, running and after a new start', async (mode) => {
      seats(75, 'me', 'ann')
      await start(); await wait(1_000)
      if (mode === 'held') { const stop = lookAtRosters(['g1']); await rosterCell('me', 'g1'); stop(); await restart() }
      const read = await readOut()
      await heard(76)
      await read.answer()
      expect(heldRoster('me', 'g1')?.v).toBe(75)
      expect(rosterVersion('me', 'g1')).toBe(76)
      await restart()
      expect(rosterVersion('me', 'g1')).toBe(76)
    })

    it('kept on disk as owed, then an older whole read: stays; a read that reaches it clears what is owed', async () => {
      seats(75, 'me', 'ann')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1']); await rosterCell('me', 'g1'); stop()
      await heard(76)
      await restart()
      expect(stored()).toMatchObject({ v: 75, owed: 76 })
      await (await readOut()).answer()
      expect(rosterVersion('me', 'g1')).toBe(76)
      await restart()
      expect(rosterVersion('me', 'g1')).toBe(76)
      seats(76, 'me', 'ann', 'bob')
      const looked = lookAtRosters(['g1']); await rosterCell('me', 'g1'); await wait(200); looked()
      expect(rosterVersion('me', 'g1')).toBe(76)
      expect(stored()).toEqual({ chat_id: 'g1', v: 76, seats: expect.any(Array) })
    })

    it('another window of the account writes a late row into the same database: a start still has 76 and its seats', async () => {
      seats(76, 'me', 'ann', 'bob')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1']); await rosterCell('me', 'g1'); stop()
      await at!.repository.transaction(() => {})
      const other = (value: unknown) => disk.commit([{ type: 'put', store: 'roster', value: { accountId: 'me', id: 'g1', value } }])
      await other({ chat_id: 'g1', owed: 75 })
      await other({ chat_id: 'g1', v: 75, seats: [['me', 'member', 'human', null]].map(([user_id, role, type, listen_mode]) => ({ user_id, role, type, listen_mode })) })
      await other({ chat_id: 'g1', owed: 76 })
      await restart()
      expect(rosterVersion('me', 'g1')).toBe(76)
      expect(heldRoster('me', 'g1')?.seats.map(seat => seat.user_id)).toEqual(['me', 'ann', 'bob'])
    })

    it.each(['retried on the clock', 'retried as the account stops'])('a roster write that fails is %s', async (mode) => {
      seats(75, 'me', 'ann')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1']); await rosterCell('me', 'g1'); stop()
      await at!.repository.transaction(() => {})
      const commit = disk.commit.bind(disk)
      let refused = 0
      const fault = vi.spyOn(disk, 'commit').mockImplementation(async operations => {
        if (operations.some(operation => operation.type === 'put' && operation.store === 'roster') && refused++ === 0) throw new DOMException('cache full', 'QuotaExceededError')
        return commit(operations)
      })
      try {
        await heard(76)
        expect(refused).toBe(1)
        if (mode === 'retried on the clock') { await wait(2_000); expect(stored()).toMatchObject({ v: 75, owed: 76 }) }
        await restart()
        expect(rosterVersion('me', 'g1')).toBe(76)
      } finally { fault.mockRestore() }
    })

    it('a stored roster is not replaced by an older whole read', async () => {
      seats(76, 'me', 'ann', 'bob')
      await start(); await wait(1_000)
      const stop = lookAtRosters(['g1']); await rosterCell('me', 'g1'); stop()
      await restart()
      seats(75, 'me', 'ann')
      await (await readOut()).answer()
      expect(heldRoster('me', 'g1')?.v).toBe(76)
      expect(rosterVersion('me', 'g1')).toBe(76)
    })
  })

  describe('roster identity storage', () => {
    beforeEach(async () => {
      vi.stubGlobal('IDBKeyRange', IDBKeyRange)
      disk = await openLocalSyncDb(new IDBFactory())
      const account = await start()
      await wait(1_000)
      await account.repository.transaction(() => {}) // drain the opening list's writes before injecting a fault
      counts()
      seats(1, 'ann')
    })
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); disk.close() })

    function failWrite(reason: DOMException): void {
      const original = FakeObjectStore.prototype.put
      vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementation(function(this: InstanceType<typeof FakeObjectStore>, ...args: Parameters<typeof original>) {
        if (this.name === 'identity') throw reason
        return original.apply(this, args)
      })
    }

    it('a local write fails: still draw the seats, with no extra read or uncommitted name', async () => {
      failWrite(new DOMException('no space left', 'QuotaExceededError'))
      const error = vi.spyOn(console, 'error')
      const stop = lookAtRosters(['g1'])
      try {
        const room = await rosterCell('me', 'g1')
        expect(room?.seats.map(seat => seat.user_id)).toEqual(['ann'])
        expect(heldRoster('me', 'g1')).toBe(room)
        await at!.repository.transaction(() => {})
        expect(at!.repository.snapshot().roster[0]?.id).toBe('g1')
        expect(imSelectors.identitiesById(at!.repository.snapshot()).ann).toBeUndefined()
        await wait(12_000)
        expect(counts()).toEqual({ list_rosters: 1 })
        expect(error).toHaveBeenCalledExactlyOnceWith('[sync/account] roster identities could not be stored', { error: expect.stringContaining('no space left') })
      } finally { stop() }
    })

    it('a retired owner cannot publish a roster', async () => {
      // Retirement yields between reclaim batches; advance this fixture's fake clock while the same promise settles.
      const retired = disk.retireAccount!('me')
      await vi.waitFor(() => retired, { interval: 1 })
      await expect(rosterCell('me', 'g1')).rejects.toThrow('retired')
      expect(heldRoster('me', 'g1')).toBeUndefined()
    })

    it.each(['AbortError', 'DataError'])('does not turn %s into a successful read', async name => {
      const reason = new DOMException('refused', name)
      failWrite(reason)
      await expect(rosterCell('me', 'g1')).rejects.toBe(reason)
      expect(heldRoster('me', 'g1')).toBeUndefined()
    })
  })

  /** A first run that read and stored the seats of g1. */
  async function held(): Promise<void> {
    const first = await start()
    const looked = lookAtRosters(['g1'])
    await wait(2_000)
    looked()
    await first.stop()
  }

  it.each([['yes', 2], ['silent', 1], ['refuses', 1]] as const)('held, looked at from the start, the connection %s: read once', async (reachable, whole) => {
    seats(0, 'me', 'ann')
    await held()
    counts()
    sockets.reachable = reachable
    const stop = lookAtRosters(['g1'])
    await start()
    await wait(60_000)
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    expect(counts()).toEqual({ my_list: whole, list_rosters: 1 })
    stop()
  })

  it('held, a group drawn from the start that asks for its seats before the channels stand: read once', async () => {
    seats(0, 'me', 'ann')
    await held()
    counts()
    await start()
    const stop = lookAtRosters(['g1'])
    const drawn = rosterCell('me', 'g1')
    await wait(60_000)
    expect((await drawn)?.seats).toHaveLength(2)
    expect(counts().list_rosters).toBe(1)
    stop()
  })

  it('is read while it is looked at: once, once for a new version, once after a break; not looked at, never', async () => {
    seats(0, 'me', 'ann')
    await start()
    await wait(1_000)
    expect(counts()).toEqual({ my_list: 2 })
    const stop = lookAtRosters(['g1'])
    await wait()
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    expect(counts()).toEqual({ list_rosters: 1 })

    goOffline()
    seats(0, 'me', 'ann', 'bob')
    await wait(60_000)
    counts()
    goOnline()
    await wait(12_000)
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(3)
    // The return reads the account log from where it was, beside my list (@@@account-log): one page, empty here.
    expect(counts()).toEqual({ my_list: 2, list_rosters: 1, sync_since: 1 })
    stop()

    goOffline()
    await wait(60_000)
    counts()
    goOnline()
    await wait(12_000)
    expect(counts()).toEqual({ my_list: 2, sync_since: 1 })
  })
})

describe('who sits in a room: not waited for (统筹 12-12)', () => {
  const seats = (v: number, ...ids: string[]) => backend.rosters.set('g1', { v, seats: ids.map(id => [id, 'member', 'human', null]) })

  it('running, a group whose seats were never read is opened: read at once, while its conversation\'s channel is still joined', async () => {
    seats(0, 'me', 'ann')
    await start()
    await wait(1_000)
    counts()
    sockets.mute = true // the conversation's join is answered by nobody
    const stopChannel = listen('chat:g1', '*', () => undefined)
    const stop = lookAtRosters(['g1'])
    await wait()
    expect(counts()).toEqual({ list_rosters: 1 })
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    stop(); stopChannel()
  })

  it.each([[0, 1], [1, 2]] as const)('from the start, shown in a line: read at once; its open says version %i, so %i read in all', async (said, reads) => {
    seats(0, 'me', 'ann')
    sockets.mute = true // no channel stands yet
    const unshown = lineShown('me', 'g1')
    const stop = lookAtRosters(['g1'])
    await start()
    await wait(1_000)
    expect(counts().list_rosters).toBe(1)
    sockets.mute = false
    await wait(30_000)
    if (said) seats(said, 'me', 'ann', 'bob')
    announceRoomChange('me', 'g1', 'roster', said) // what the line's open says once its channel stands
    await wait(2_000)
    expect(counts().list_rosters ?? 0).toBe(reads - 1)
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(said ? 3 : 2)
    stop(); unshown()
  })

  it('from the start, in no line and never held: read at once, and once more after its head stands', async () => {
    seats(0, 'me', 'ann')
    sockets.mute = true
    const stop = lookAtRosters(['g1'])
    await start()
    await wait(1_000)
    expect(counts().list_rosters).toBe(1)
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    sockets.mute = false
    await wait(30_000)
    expect(counts().list_rosters).toBe(1)
    stop()
  })
})

describe('what left my list', () => {
  it('left on another device: out of the list, off the screen, its messages gone; nothing is asked', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    const closed: string[] = [], stop = subscribeChatRemovals(() => ['g1', 'g2'], id => closed.push(id))
    push(backend.server.leave('g1', 'left'))
    await wait()
    expect(account.names()).toEqual(['dm1', 'g2'])
    expect(account.removed).toEqual(expect.arrayContaining(['g1', 'g1/a']))
    expect(account.unreadable).toEqual(expect.arrayContaining(['g1', 'g1/a']))
    expect(new Set(closed)).toEqual(new Set(['g1']))
    expect(counts()).toEqual({})
    stop()
  })

  it('my own leaving: out at once, and the server\'s word for it afterwards changes nothing', async () => {
    const account = await start()
    await wait(1_000)
    const said = backend.server.leave('g1', 'left')
    account.account.left('g1', 'left', said[0]!.payload.list_v as string)
    expect(account.names()).not.toContain('g1')
    push(said)
    await wait()
    expect(account.names()).toEqual(['dm1', 'g2'])
  })
})

describe('my message as the server took it (冷审 12-12)', () => {
  it('summarizes an inaccessible widget and a chat link in the receipt, preserving the sent text', async () => {
    const account = await start()
    await wait(1_000)
    const content = 'gugu-widget://private\n\ngugu-chat://11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222'
    const receipt = { id: 'reference-preview', chat_id: 'dm1', seq: 1, created_at: new Date().toISOString(),
      sender_user_id: 'me', content, content_type: 'text' }
    account.account.sent(receipt as never)
    await wait()
    expect(account.row('dm1')?.last_message_preview).toBe('[引用]\n\n[引用消息]')
    expect(receipt.content).toBe(content)
  })

  it('reopens a stored sticker with its marker before receiving any new list', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const factory = new IDBFactory()
    disk = await openLocalSyncDb(factory)
    try {
      const account = await start()
      await wait(1_000)
      account.account.sent({ id: 'mine-sticker', chat_id: 'dm1', seq: 1, created_at: new Date().toISOString(), sender_user_id: 'me',
        content: 'sticker.webp', content_type: 'attachment', is_sticker: true } as never)
      goOffline()
      await drainBeforeClosingSuppliedDisk(account)
      disk.close()
      disk = await openLocalSyncDb(factory)
      const reopened = await start()
      expect(reopened.row('dm1')).toMatchObject({ last_message_preview: 'sticker.webp', last_message_is_sticker: true })
    } finally {
      try { if (at) await drainBeforeClosingSuppliedDisk(at) } finally { disk.close(); vi.unstubAllGlobals() }
    }
  })

  it('a sticker I sent is said as an image in the list before its push comes', async () => {
    const account = await start()
    await wait(1_000)
    account.account.sent({ id: 'mine-sticker', chat_id: 'dm1', seq: 900, created_at: new Date().toISOString(), sender_user_id: 'me',
      content: 'sticker.webp', content_type: 'attachment', is_sticker: true } as never)
    await wait()
    expect(account.row('dm1')).toMatchObject({ last_message_preview: 'sticker.webp', last_message_is_sticker: true })
  })
})

describe('one I just opened', () => {
  const opened = { id: 'new', kind: 'dm' as const, name: '', peer_user_id: 'peer-of-new', created_at: new Date().toISOString() }
  it('is drawn at once; the server\'s word for it brings its row, and nothing is read', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    account.account.opened(opened)
    expect(account.row('new')).toMatchObject({ peer_user_id: 'peer-of-new' })
    push(backend.server.add('new', 'dm'))
    push(backend.server.settings('new', { pinned: true }))
    await wait()
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2', 'new'])
    expect(account.row('new')).toMatchObject({ is_pinned: true })
    expect(counts()).toEqual({})
  })

  it('opened while my channel is down: the read after it stands replaces what was drawn, as one row', async () => {
    const account = await start()
    await wait(1_000)
    goOffline()
    account.account.opened(opened)
    backend.server.add('new', 'dm')
    backend.server.message('new', 'peer-of-new', false)
    await wait(60_000)
    expect(account.row('new')).toMatchObject({ calls: 0 })
    goOnline()
    await wait(12_000)
    expect(account.rows().filter(row => row.id === 'new')).toEqual([expect.objectContaining({ calls: 1, last_message_preview: expect.stringMatching(/^m/) })])
  })

  it('opened, and the server has none such: gone with the next whole read', async () => {
    const account = await start()
    await wait(1_000)
    account.account.opened({ ...opened, id: 'ghost' })
    goOffline()
    await wait(60_000)
    goOnline()
    await wait(12_000)
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2'])
  })
})

describe('whether its messages stay', () => {
  it('not to be read, then mine again, then an older word that it is not: the messages stay', async () => {
    const { readMessagePage } = await import('../../../../../apps/desktop/src/lib/messageIngest')
    const { openConversation } = await import('../../../../../apps/desktop/src/lib/conversationReads')
    const account = await start()
    await wait(1_000)
    const older = backend.server.leave('g2', 'left')
    push(older)
    await wait()
    expect(account.unreadable).toEqual(['g2'])
    push(backend.server.join('g2'))
    await wait()
    push(backend.server.message('g2', 'ann', false))
    let opened = false
    void openConversation('me', 'g2').then(() => { opened = true })
    await vi.waitFor(async () => { await wait(); expect(opened).toBe(true) })
    push(older)
    await wait()
    let held: string[] | null = null
    void readMessagePage('me', { chatId: 'g2', limit: 10 }).then((page) => { held = page.rows.map(row => row.id) })
    await vi.waitFor(async () => { await wait(); expect(held).toEqual(['m0']) })
    expect(account.unreadable).toEqual(['g2'])
    expect(account.names()).toContain('g2')
  })
})

describe('a message that cannot be read', () => {
  it('keeps its place among the others, opened, heard or missed, and is read no more often; what it says next is drawn', async () => {
    const { attachChatLine } = await import('../../../../../apps/desktop/src/lib/chatLineChannel')
    const { openConversation } = await import('../../../../../apps/desktop/src/lib/conversationReads')
    const { readMessagePage } = await import('../../../../../apps/desktop/src/lib/messageIngest')
    // The database takes a comment on nothing; this client does not.
    const says = (bad: boolean) => { if (bad) backend.said.set(`m${backend.server.chats.get('g2')!.messages.length}`, { annotations: [{ number: 1, target: '', comment: 'c', promptText: 'p' }] }); backend.server.message('g2', 'ann', false) }
    for (let i = 0; i < 30; i++) says(i === 12)
    await start()
    await wait(1_000)
    counts()
    const failed = vi.fn()
    const stop = attachChatLine({ userId: 'me', chatId: 'g2', open: () => openConversation('me', 'g2'), failed, current: vi.fn(),
      noteCommittedMessages: vi.fn(), setMemberReadSeqs: vi.fn(), readMemberReadSeqs: () => ({}) })
    const held = async (): Promise<string[]> => {
      let rows: string[] | null = null
      void readMessagePage('me', { chatId: 'g2', limit: 50 }).then(page => { rows = page.rows.map(row => `${row.id}${row.unreadable ? ' unreadable' : ''}`).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))) })
      await vi.waitFor(async () => { await wait(); expect(rows).not.toBeNull() })
      return rows!
    }
    /** The store writes in its own time. */
    const holds = (rows: string[]) => vi.waitFor(async () => { expect(await held()).toEqual(rows) })
    const all = (count: number, ...bad: number[]) => Array.from({ length: count }, (_, i) => `m${i}${bad.includes(i) ? ' unreadable' : ''}`)
    try {
      await wait(5_000)
      await holds(all(30, 12))
      await wait(60_000)
      expect(counts()).toEqual({ open_chat: 1, events_since: 1 })

      says(true); pushOpen('g2'); says(false); pushOpen('g2')
      await wait(1_000)
      await holds(all(32, 12, 30))
      expect(counts()).toEqual({})

      goOffline()
      says(true); says(false)
      await wait(60_000)
      goOnline()
      await wait(60_000)
      await holds(all(34, 12, 30, 32))
      const { open_chat: opened, changed_in: again } = counts()
      expect([opened, again]).toEqual([undefined, undefined])

      // Its sender edits it: the next number of the conversation, with a row that can be read.
      const row = { id: 'm32', chat_id: 'g2', sender_user_id: 'ann', seq: 33, ev: 35, content: 'mended', content_type: 'text', created_at: new Date().toISOString(), reactions: [], deliveries: [], delivery_blocks: [] }
      push([{ channel: 'chat:g2', event: 'message', payload: { ev: 35, row } }])
      await wait(1_000)
      await holds(all(34, 12, 30))
      expect(failed).not.toHaveBeenCalled()
    } finally { stop() }
  })
})

describe('a network that lets HTTP through and no socket (SPEC scenario 16)', () => {
  it('half an hour: the list is polled by nobody; each conversation opened is read once and is as it is now, after a request without an answer too', async () => {
    const { attachChatLine } = await import('../../../../../apps/desktop/src/lib/chatLineChannel')
    const { openConversation } = await import('../../../../../apps/desktop/src/lib/conversationReads')
    sockets.reachable = 'refuses'
    const closing: Array<() => void> = []
    const open = async (chatId: string) => {
      let done = false
      closing.push(attachChatLine({ userId: 'me', chatId, open: () => openConversation('me', chatId).then(opened => { done = true; return opened }), failed: vi.fn(), current: vi.fn(),
        noteCommittedMessages: vi.fn(), setMemberReadSeqs: vi.fn(), readMemberReadSeqs: () => ({}) }))
      await vi.waitFor(async () => { await wait(); expect(done).toBe(true) })
    }
    const held = async (chatId: string) => {
      const { readMessagePage } = await import('../../../../../apps/desktop/src/lib/messageIngest')
      let rows: string[] | null = null
      void readMessagePage('me', { chatId, limit: 10 }).then(page => { rows = page.rows.map(row => row.id) })
      await vi.waitFor(async () => { await wait(); expect(rows).not.toBeNull() })
      return rows
    }
    try {
      await start()
      await wait(60_000)
      counts()
      await wait(30 * 60_000)
      expect(counts()).toEqual({})
      backend.server.message('g2', 'ann', false)
      await open('g2')
      expect(await held('g2')).toEqual(['m0'])
      await wait(60_000)
      expect(counts()).toEqual({ open_chat: 1 })

      // One request gets no answer: without a socket that is a link that is down, and nothing goes by itself to find out.
      backend.offline = true
      await open('g1').catch(() => undefined)
      expect(link.state()).toBe('down')
      backend.offline = false
      counts()
      await wait(30 * 60_000)
      expect([counts(), link.state()]).toEqual([{}, 'down'])
      backend.server.message('g1/a', 'ann', false)
      await open('g1/a')
      expect(await held('g1/a')).toEqual(['m1'])
      expect(link.state()).toBe('up')
      await wait(60_000)
      const read = counts()
      expect(read.open_chat).toBe(2) // the one opened, and the one that waited
      expect(read.my_list).toBe(1) // the return's
    } finally { for (const close of closing) close() }
  })
})

describe('people', () => {
  const name = (id: string) => imSelectors.identitiesById(at!.repository.snapshot())[id]?.display_name

  it.each([false, true])('keeps a delayed name and avatar through a remote pin (publication queued: %s)', async queued => {
    const account = await start()
    await wait(1_000)
    const { readPeopleInto } = await import('../../../../../apps/desktop/src/lib/account/readPeopleInto')
    const peer = 'peer-of-dm1'
    const held = () => imSelectors.identitiesById(account.repository.snapshot())[peer]
    expect(held()?.display_name).toBe('dm1')
    counts()
    const gate = Promise.withResolvers<void>()
    backend.people.set(peer, 'hello')
    backend.avatars.set(peer, '/new.png')
    backend.peopleGate = gate.promise
    const read = readPeopleInto(account.repository, [peer])
    await wait()
    expect(counts()).toEqual({ users: 1 })
    expect(held()?.display_name).toBe('dm1')
    const block = Promise.withResolvers<void>()
    const pending = queued ? account.repository.transaction(() => block.promise) : undefined
    gate.resolve()
    if (!queued) await read
    await wait()
    try {
      expect(held()?.display_name).toBe(queued ? 'dm1' : 'hello')
      push(backend.server.settings('dm1', { pinned: true }))
      await wait()
      expect(account.row('dm1')?.is_pinned).toBe(true)
    } finally { block.resolve() }
    await Promise.all([read, pending])
    await wait()
    expect(held()).toMatchObject({ display_name: 'hello', avatar: '/new.png' })
    expect(counts()).toEqual({})
    await account.stop()
    const reopened = await start()
    expect(reopened.row('dm1')?.is_pinned).toBe(true)
    expect(imSelectors.identitiesById(reopened.repository.snapshot())[peer]).toMatchObject({ display_name: 'hello', avatar: '/new.png' })
  })

  it('a late row of my list with the person from before a rename: read again, the new name stays (@@@people-said)', async () => {
    backend.server.add('dm9', 'dm', null, false)
    backend.people.set('peer-of-dm9', 'dm9')
    await start()
    await wait(1_000)
    push(backend.server.join('dm9'))
    await wait(1_000)
    expect(name('peer-of-dm9')).toBe('dm9')
    backend.people.set('peer-of-dm9', 'New name')
    logs('agent_changed', { agent_user_id: 'peer-of-dm9' })
    await wait(1_000)
    expect(name('peer-of-dm9')).toBe('New name')
    backend.server.chats.get('dm9')!.seat = null
    push(backend.server.join('dm9')) // late: carries the person as the server read it before the rename
    await wait(12_000)
    expect(name('peer-of-dm9')).toBe('New name')
  })

  it('somebody changed their name: they are read once and stored; a read that failed is tried on the clock', async () => {
    await start()
    await wait(1_000)
    backend.log = 0
    counts()
    backend.people.set('peer-of-dm1', 'New name'); backend.refuses = true
    logs('agent_changed', { agent_user_id: 'peer-of-dm1' })
    await wait(500)
    expect(counts()).toEqual({ sync_since: 1, users: 1 })
    expect(name('peer-of-dm1')).toBe('dm1')
    backend.refuses = false
    await wait(1_000)
    expect(counts()).toEqual({ users: 1 })
    expect(name('peer-of-dm1')).toBe('New name')
    logs('agent_changed', { agent_user_id: 'nobody I hold' })
    await wait(1_000)
    expect(counts()).toEqual({ sync_since: 1 })
  })

  it('somebody is gone: said by the event, with no read', async () => {
    await start()
    await wait(1_000)
    backend.log = 0
    counts()
    logs('agent_changed', { agent_user_id: 'peer-of-dm1', removed_at: '2026-12-01T00:00:00Z' })
    await wait(1_000)
    expect(counts()).toEqual({ sync_since: 1 })
    expect(imSelectors.identitiesById(at!.repository.snapshot())['peer-of-dm1']?.removed_at).toBe('2026-12-01T00:00:00Z')
  })

  it('a new direct conversation is drawn with its other side known, and nothing is read', async () => {
    const account = await start()
    await wait(1_000)
    counts()
    const known: unknown[] = []
    const stop = account.repository.subscribe(imSelectors.identitiesById, held => known.push(held['peer-of-dm9']?.display_name))
    push(backend.server.add('dm9', 'dm'))
    await wait()
    expect(account.row('dm9')).toMatchObject({ peer_user_id: 'peer-of-dm9' })
    expect(known).toContain('dm9')
    expect(counts()).toEqual({})
    stop()
  })

  it('an answer without the other side of a direct conversation: its row is drawn and stored without a name, and they are read by id, on the clock', async () => {
    backend.without.add('peer-of-dm1'); backend.refuses = true
    const account = await start()
    await wait(500)
    expect(account.names()).toEqual(['dm1', 'g1', 'g1/a', 'g2'])
    expect(account.row('dm1')).toMatchObject({ peer_user_id: 'peer-of-dm1' })
    expect(name('peer-of-dm1')).toBeUndefined()
    expect(account.repository.snapshot().chat.map(row => row.id)).toContain('dm1')
    expect(counts()).toMatchObject({ users: 1 })
    backend.refuses = false
    await wait(1_000)
    expect(name('peer-of-dm1')).toBe('peer-of-dm1')
    expect(counts()).toMatchObject({ users: 1 })
  })
})

describe('another account signs in', () => {
  it('an answer still out for the last one is drawn and stored for nobody', async () => {
    backend.held = []
    const account = await start()
    await wait(1_000)
    expect(backend.held.length).toBeGreaterThan(0)
    const drawn = account.published.length
    account.account.stop()
    for (const answer of backend.held.splice(0)) answer()
    await wait(1_000)
    expect(account.published).toHaveLength(drawn)
    expect(account.loads).not.toContainEqual({ read: true, state: 'idle' })
    expect(account.repository.snapshot().chat).toEqual([])
  })
})

describe('what a push rings for', () => {
  it('once: not again after a start on the same disk', async () => {
    const { subscribeMessageArrivals } = await import('../../../../../apps/desktop/src/lib/messageArrivals')
    const rang: string[] = [], stop = subscribeMessageArrivals((_viewer, arrivals) => rang.push(...arrivals.map(arrival => arrival.id)))
    await start()
    await wait(1_000)
    const said = backend.server.message('g1', 'ann', true)
    push(said)
    await wait()
    expect(rang).toEqual(['m0'])
    await at!.stop()
    await start()
    await wait(1_000)
    push(said)
    await wait()
    expect(rang).toEqual(['m0'])
    stop()
  })
})

describe('a saved screen', () => {
  it('names conversations not in my list: one question after the first whole answer, and what is archived goes', async () => {
    backend.server.add('old', 'group'); backend.server.archive('old')
    backend.server.add('seatless', 'topic', 'g1', false)
    const closed: string[] = []
    const stop = subscribeChatRemovals(() => ['g1', 'old', 'seatless'], id => closed.push(id))
    await start()
    await wait(1_000)
    expect(new Set(closed)).toEqual(new Set(['old']))
    expect(counts()).toEqual({ my_list: 2, chats: 1 })
    stop()
  })

  it('that question is not answered: nothing is taken from the screen, and it is asked again with the next whole answer', async () => {
    backend.server.add('old', 'group'); backend.server.archive('old')
    backend.refuses = true
    const closed: string[] = []
    const stop = subscribeChatRemovals(() => ['old'], id => closed.push(id))
    await start()
    await wait(1_000)
    expect(closed).toEqual([])
    backend.refuses = false
    await at!.account.refresh()
    await wait()
    expect(closed).toEqual(['old'])
    stop()
  })
})

describe('a read refused, then the socket closed by the server (r1, 统筹 12-12)', () => {
  const seats = (v: number, ...ids: string[]) => backend.rosters.set('g1', { v, seats: ids.map(id => [id, 'member', 'human', null]) })

  it('only watched rooms report a refusal and share a single scheduled retry', async () => {
    seats(0, 'me', 'ann')
    await start()
    await wait(1_000)
    expect(counts().list_rosters).toBeUndefined()
    backend.refusing.add('list_rosters')
    const failed = vi.fn()
    const close = lookAtRosters(['g1'], failed)
    const closeAgain = lookAtRosters(['g1'])
    await wait()
    expect(counts()).toEqual({ list_rosters: 1 })
    expect(failed).toHaveBeenCalledTimes(1)
    backend.refusing.clear()
    await wait(1_500)
    expect(counts()).toEqual({ list_rosters: 1 })
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    close()
    closeAgain()
    await wait(2_000)
    expect(counts().list_rosters).toBeUndefined()
  })

  it('the seats refused once: read again 1 s later, and drawn', async () => {
    seats(0, 'me', 'ann')
    await start()
    await wait(1_000)
    counts()
    backend.refusing.add('list_rosters')
    const stop = lookAtRosters(['g1'])
    await wait()
    expect(counts()).toEqual({ list_rosters: 1 })
    backend.refusing.clear()
    await wait(1_500)
    expect(counts()).toEqual({ list_rosters: 1 })
    expect(heldRoster('me', 'g1')?.seats).toHaveLength(2)
    stop()
  })

  it.each([['as it is', false], ['the OS said offline at the start', true]] as const)('started with an expired sign-in (%s), the seats refused, renewed, then the socket closed: it connects again and the seats are read', async (_case, offline) => {
    seats(0, 'me', 'ann')
    if (offline) link.os(false)
    publishRendererSession('SIGNED_IN', { access_token: 't0', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) - 3_600 } as never)
    backend.refusing.add('list_rosters')
    const stop = lookAtRosters(['g1'])
    await start()
    await wait(300)
    const refused = counts().list_rosters
    backend.refusing.clear()
    await wait(1_200) // its turn on the clock comes while the sign-in is still the expired one
    publishRendererSession('TOKEN_REFRESHED', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 3_600 } as never)
    await wait(5_000)
    const before = sockets.sockets.length, probes = sockets.probes
    sockets.sockets.at(-1)!.drop() // the server closes it
    await wait(10_000)
    expect({ refused, socketsOrProbes: sockets.sockets.length - before + sockets.probes - probes > 0, seats: heldRoster('me', 'g1')?.seats.length })
      .toEqual({ refused: 1, socketsOrProbes: true, seats: 2 })
    stop()
  })
})

describe('one socket after the server closes it (统筹 12-12)', () => {
  it.each([['the OS says nothing', false], ['the OS said offline', true]] as const)('%s: one live socket after, each channel joined once on it', async (_case, offline) => {
    await start()
    await wait(2_000)
    if (offline) link.os(false)
    sockets.sockets.at(-1)!.drop()
    await wait(60_000)
    const live = sockets.sockets.filter(socket => socket.readyState === 1)
    expect(live).toHaveLength(1)
    expect(live[0]!.frames.filter(frame => frame.event === 'phx_join').map(frame => frame.topic).sort()).toEqual(['chat:g1:head', 'chat:g2:head', 'gugu:user:me:events', 'user:me'])
  })
})

describe('a first sign-in: the list after the channels it brought (@@@first-whole)', () => {
  const manyGroups = (n: number) => { for (let i = 0; i < n; i += 1) backend.server.add(`many${i}`, 'group') }
  const lists = () => asked.filter(({ name }) => name === 'my_list').map(({ ids }) => ids)
  const headsAnswered = () => sockets.sockets.length > 0 && [...backend.server.chats.values()].filter(c => c.kind === 'group' && c.seat)
    .every(c => joins().includes(`chat:${c.id}:head`)) && sockets.inFlight === 0
  /** Holds my_list's answers, noting at each request whether every group channel had joined and been answered. */
  function holdNoting(): boolean[] {
    const noted: boolean[] = [], held: Array<() => void> = []
    held.push = (...answers) => { noted.push(headsAnswered()); return Array.prototype.push.apply(held, answers) }
    backend.held = held
    return noted
  }

  it('more groups than one wave of joins: the list twice, nothing by id, the second once every group channel answered', async () => {
    manyGroups(40)
    const noted = holdNoting()
    await start()
    await wait(3_000)
    expect(lists()).toEqual([null]) // my own channel stands; the first list is not answered yet
    for (const answer of backend.held!.splice(0)) answer()
    await wait(20_000)
    expect(lists()).toEqual([null, null])
    expect(noted).toEqual([false, true])
    for (const answer of backend.held!.splice(0)) answer()
    backend.held = null
    await wait(60_000)
    expect(lists()).toEqual([null, null])
    expect(at!.names()).toContain('many39')
  })

  it('the first list hangs and fails at its deadline: nothing goes before it, the next try lists, and the list once more after its channels', async () => {
    manyGroups(40)
    backend.held = []
    await start()
    await wait(30_000)
    expect(lists()).toEqual([null])
    backend.heldFail = true
    for (const answer of backend.held.splice(0)) answer()
    backend.held = null
    await wait(1) // it fails before anything else is answered
    backend.heldFail = false
    await wait(60_000)
    expect(lists()).toEqual([null, null, null])
    expect(at!.names()).toContain('many39')
  })

  it('no channel refused: the list once more as the last group channel answers, not later', async () => {
    manyGroups(40)
    backend.held = []
    await start()
    await wait(3_000)
    for (const answer of backend.held.splice(0)) answer()
    backend.held = null
    const whileJoining: Array<ReadonlyArray<readonly string[] | null>> = []
    for (let steps = 0; !headsAnswered() && steps < 60_000; steps += 1) { whileJoining.push(lists()); await wait(1) }
    expect(whileJoining.every(read => read.length === 1)).toBe(true)
    expect([headsAnswered(), lists()]).toEqual([true, [null, null]])
  })

  it('a refresh out when the first channels have all answered: once it is over, the list once more, nothing by id', async () => {
    manyGroups(40)
    backend.held = []
    const account = await start()
    await wait(3_000)
    for (const answer of backend.held.splice(0)) answer()
    await wait(0) // the first answer is in; its channels are being joined
    const refreshed = account.account.refresh() // sent before they stand, held
    await wait(5_000)
    expect([headsAnswered(), lists()]).toEqual([true, [null, null]])
    for (const answer of backend.held.splice(0)) answer()
    backend.held = null
    await refreshed
    await wait(60_000)
    expect(lists()).toEqual([null, null, null])
    expect(account.names()).toContain('many39')
  })

  it('the read after the first channels fails: it is tried again on the clock, and nothing is read by id', async () => {
    manyGroups(40)
    backend.held = []
    await start()
    await wait(3_000)
    for (const answer of backend.held.splice(0)) answer() // the first answer; the next one asked is held
    await wait(5_000)
    expect([headsAnswered(), lists()]).toEqual([true, [null, null]])
    backend.heldFail = true
    for (const answer of backend.held.splice(0)) answer()
    backend.held = null
    await wait(1)
    backend.heldFail = false
    await wait(60_000)
    expect(lists()).toEqual([null, null, null])
  })

  it('one group channel always refused: the list twice all the same, and nothing by id (the second list answers for it)', async () => {
    sockets.refused.add('chat:g1:head')
    await start()
    await wait(120_000)
    expect(lists()).toEqual([null, null])
  })
})

// From the merge review (Q871), as written: a dissolution told by my list marks the group for the one list, a leave does
// not, and a stopped account leaves no mark.
it('Q871 archive from another device tells the sidebar, without telling it about a mere leave', async () => {
 const { readArchivedGroups, forgetArchivedGroups }=await import('../../../../../apps/desktop/src/lib/archivedGroupsRead')
 forgetArchivedGroups()
 const a=await start()
 await wait(1_000)
 expect(a.names()).toContain('g1')
 push(backend.server.leave('g2','left'))
 push(backend.server.archive('g1'))
 await wait()
 expect(a.names()).not.toContain('g1')
 expect(a.removed).toContain('g1')
 expect(readArchivedGroups().has('g2')).toBe(false)
 expect(readArchivedGroups().has('g1')).toBe(true)
})
it('Q871 a stopped account leaves no archived group marker',async()=>{
 const { readArchivedGroups, forgetArchivedGroups, noteGroupArchived }=await import('../../../../../apps/desktop/src/lib/archivedGroupsRead')
 const a=await start(); await wait(1000);noteGroupArchived('fixture-group',true)
 try { await a.stop(); at=null;expect(readArchivedGroups().has('fixture-group')).toBe(false) }
 finally{forgetArchivedGroups()}
})
