// @vitest-environment jsdom
/**
 * @@@in-view through the app's own store: a conversation is drawn by ChatProvider over the document's real connection,
 * and everything its row ever showed is kept, so a badge that lit for one frame is a failure.
 */
import { act, createElement, useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../support/realtimeServer'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { IDBDatabase, IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { olderDatabase, olderRow } from '../lib/sync/olderBuild'
import { asked, backend, goOffline, goOnline, push, pushOpen, resetBackend, wait } from '../lib/sync/account'

const disk = vi.hoisted(() => ({ adapter: null as unknown }))
vi.mock('../../../../apps/desktop/src/lib/supabase', async () => (await import('../lib/sync/account')).supabaseMock())
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('../lib/sync/account')).writeRead,
}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
vi.mock('../../../../apps/desktop/src/lib/agentPresenceStore', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/agentPresenceStore')>(),
  subscribeAgentPresenceRosters: () => () => undefined, subscribeAgentPresenceChanges: () => () => undefined,
}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/lib/imRepository')>()
  return { ...actual, openImRepository: (userId: string) => actual.openImRepository(userId, { adapter: disk.adapter as never }) }
})

const { publishRendererSession } = await import('../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb, openLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { ChatProvider } = await import('../../../../apps/desktop/src/store/chat')
const { useChatStore } = await import('../../../../apps/desktop/src/store/chatContext')
const { useChatConversation } = await import('../../../../apps/desktop/src/store/useChatConversation')
const { useReportChatOnScreen } = await import('../../../../apps/desktop/src/lib/onScreenChat')
const { isConversationCurrent } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { lookAtRosters } = await import('../../../../apps/desktop/src/lib/rosterChanges')
const { chatAttention } = await import('@gugu/core/shared/ui/chatModels')

/** What the row of g1 showed, each change of it. */
const badges: number[] = []
let follow: (following: boolean) => void = () => undefined
let loaded: string[] = []
let shown: unknown
function List() {
  const row = useChatStore('chats').chats.find(chat => chat.id === 'g1')
  shown = row
  const badge = row ? chatAttention(row).callsYou + Number(chatAttention(row).news) : 0
  useLayoutEffect(() => { if (badges.at(-1) !== badge) badges.push(badge) }, [badge])
  return null
}
function Conversation() {
  const line = useChatConversation('g1', useChatStore('conversations').conversations)
  useReportChatOnScreen('g1')
  const { setFollowingTail } = line
  useLayoutEffect(() => { follow = setFollowingTail; setFollowingTail(true) }, [setFollowingTail])
  loaded = line.messages.map(message => message.id)
  return null
}

function observeIdbTurns() {
  const pending = new Set<Promise<void>>()
  function track(target: EventTarget, end: string[]): void {
    const finished = new Promise<void>(resolve => {
      for (const event of end) target.addEventListener(event, () => resolve(), { once: true })
    })
    pending.add(finished)
    void finished.then(() => pending.delete(finished))
  }
  const open = IDBFactory.prototype.open
  const transaction = IDBDatabase.prototype.transaction
  const opening = vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(function (this: IDBFactory, ...args: Parameters<typeof open>) {
    const request = open.apply(this, args)
    track(request, ['success', 'error'])
    return request
  })
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
    const work = transaction.apply(this, args)
    track(work, ['complete', 'abort'])
    return work
  })
  return {
    async drain() {
      for (;;) {
        // A transaction's completion can submit the next one. Check after its real event loop turn.
        await new Promise<void>(resolve => setImmediate(resolve))
        if (!pending.size) return
        await Promise.all(pending)
      }
    },
    stop() { opening.mockRestore(); transactions.mockRestore(); pending.clear() },
  }
}
// The clock advances network timers, not fake-indexeddb's real event-loop work. Let work already
// submitted by this clock tick finish, without adding any virtual time or weakening the assertions.
let idb: ReturnType<typeof observeIdbTurns>
const settle = (ms = 200) => act(async () => {
  await wait(ms)
  await idb.drain()
  await wait(0)
})
async function front(visible: boolean) {
  Object.defineProperty(document, 'visibilityState', { value: visible ? 'visible' : 'hidden', configurable: true })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
}
const calls = () => backend.server.message('g1', 'ann', true)
const reads = () => asked.filter(({ name }) => name === 'read').length
/** Nothing is left unread on the server either. */
const readAll = () => { const { seat, messages } = backend.server.chats.get('g1')!; return seat!.read === messages.length }

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  idb = observeIdbTurns()
  resetBackend()
  badges.length = 0
  disk.adapter = createMemoryLocalSyncDb()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  backend.server.add('g1', 'group'); backend.server.add('g2', 'group')
  harness = createReactHarness()
  await front(true)
  await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(List), createElement(Conversation)), { auth: { id: 'me' } })
  await settle(2_000)
  // Its first open runs through the message store, which loads parts of itself on the first use.
  await vi.waitFor(async () => { await settle(); expect(isConversationCurrent('me', 'g1')).toBe(true) }, { timeout: 5_000 })
  asked.length = 0
})
afterEach(async () => {
  try { harness.cleanup(); await settle(2_000) }
  finally { idb.stop(); vi.useRealTimers() }
})

describe('the group I am looking at the end of', () => {
  it('its list\'s channel first, its own second: never lit, and read', async () => {
    push(calls()); await settle(50)
    pushOpen('g1')
    await vi.waitFor(async () => { await settle(); expect(loaded).toEqual(['m0']) })
    expect(badges).toEqual([0])
    expect(readAll()).toBe(true)
  })

  it('its own channel first, the list\'s second: never lit, and read', async () => {
    const said = calls()
    pushOpen('g1'); await settle(50)
    push(said); await settle(1_000)
    expect(badges).toEqual([0])
    expect(readAll()).toBe(true)
  })

  it('two calls one after the other: never lit', async () => {
    push(calls()); pushOpen('g1'); await settle(300)
    push(calls()); pushOpen('g1'); await settle(1_000)
    expect(badges).toEqual([0])
    expect(readAll()).toBe(true)
  })

  it('a whisper between others is its latest: never lit, and the read goes as far as it', async () => {
    const said = backend.server.message('g1', 'ann', false)
    const { messages } = backend.server.chats.get('g1')!
    push(said); pushOpen('g1')
    messages.push({ ...messages[0]!, id: 'between', seq: 2, whisper: true, call: null })
    pushOpen('g1')
    await settle(1_000)
    expect(badges).toEqual([0])
    sockets.sockets.at(-1)!.fail('chat:g1:head') // its row is read when that stands again, and says the whisper's seq
    await settle(5_000)
    expect(badges).toEqual([0])
    expect(readAll()).toBe(true)
  })

  it('scrolled up: lit; back at the end: read at once', async () => {
    await act(async () => follow(false))
    push(calls()); pushOpen('g1'); await settle(1_000)
    expect(badges).toEqual([0, 2])
    expect(reads()).toBe(0)
    await act(async () => follow(true))
    await settle()
    expect(badges).toEqual([0, 2, 0])
    expect(readAll()).toBe(true)
  })

  it('the list\'s channel does not stand: a message that came on its own is read all the same', async () => {
    sockets.refused.add('chat:g1:head')
    sockets.sockets.at(-1)!.fail('chat:g1:head')
    await settle(5_000)
    calls(); pushOpen('g1')
    await vi.waitFor(async () => { await settle(); expect(loaded).toEqual(['m0']) })
    await settle()
    expect(readAll()).toBe(true)
    expect(badges).toEqual([0])
  })

  it('its own channel does not stand: not read, and lit; it stands again: what was missed is read, then it goes out', async () => {
    sockets.refused.add('chat:g1')
    sockets.sockets.at(-1)!.fail('chat:g1')
    await settle(50)
    push(calls()); await settle(500)
    expect(badges).toEqual([0, 2])
    expect(reads()).toBe(0)
    sockets.refused.clear()
    await settle(60_000)
    expect(loaded).toEqual(['m0'])
    expect(badges).toEqual([0, 2, 0])
    expect(readAll()).toBe(true)
  })
})

describe('called while I was away', () => {
  it('two calls in the background; back a minute later: out at once, and no late answer lights it again', async () => {
    await front(false)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(60_000)
    expect(badges).toEqual([0, 2, 3])
    expect(reads()).toBe(0)
    backend.held = []
    await front(true)
    await settle()
    expect(badges).toEqual([0, 2, 3, 0])
    expect(readAll()).toBe(true)
    for (const answer of backend.held) answer()
    backend.held = null
    await settle(30_000)
    expect(badges).toEqual([0, 2, 3, 0])
  })

  it('the answer that was as of before my read comes after it: it does not light it again', async () => {
    await front(false)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(60_000)
    backend.held = []
    sockets.sockets.at(-1)!.fail('chat:g1:head') // its group is read again when it stands
    await settle(3_000)
    expect(backend.held).toHaveLength(1)
    await front(true)
    await settle()
    expect(badges.at(-1)).toBe(0)
    const shown = badges.length
    for (const answer of backend.held) answer()
    backend.held = null
    await settle(30_000)
    expect(badges).toHaveLength(shown)
    expect(readAll()).toBe(true)
  })

  // What a late answer leaves behind must not hide the next call: a call missed is worse than a badge too many.
  it.each(['the late answer, then the call', 'the call, then the late answer'])('read, and away again with an old answer still out: the next call lights it (%s)', async (order) => {
    await front(false)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(60_000)
    backend.held = []
    sockets.sockets.at(-1)!.fail('chat:g1:head')
    await settle(3_000)
    expect(backend.held).toHaveLength(1)
    await front(true); await settle()
    expect(badges.at(-1)).toBe(0)
    await front(false)
    const late = async () => { for (const answer of backend.held!) answer(); backend.held = null; await settle(5_000) }
    const called = async () => { push(calls()); pushOpen('g1'); await settle(5_000) }
    badges.length = 0
    if (order.startsWith('the late')) { await late(); expect(badges).toEqual([]); await called() } else { await called(); await late() }
    expect(badges).toEqual([2])
    push(calls()); pushOpen('g1'); await settle(60_000)
    expect(badges).toEqual([2, 3])
    await front(true); await settle()
    expect(badges).toEqual([2, 3, 0])
    expect(readAll()).toBe(true)
  })

  it('read, an old answer, then somebody joins: only the group\'s people are read and it stays out; the next call lights it', async () => {
    const roster = (v: number, ...ids: string[]) => backend.rosters.set('g1', { v, seats: ids.map(id => [id, 'member', 'human', null]) })
    roster(1, 'me', 'ann')
    const leave = lookAtRosters(['g1'])
    await front(false)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(60_000)
    backend.held = []
    sockets.sockets.at(-1)!.fail('chat:g1:head')
    await settle(3_000)
    expect(backend.held).toHaveLength(1)
    await front(true); await settle()
    for (const answer of backend.held) answer()
    backend.held = null
    await settle(60_000)
    badges.length = 0; asked.length = 0
    roster(2, 'me', 'ann', 'bob')
    push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v: 2 } }])
    await settle(30_000)
    expect(asked).toEqual([{ name: 'list_rosters', ids: ['g1'] }])
    expect(badges).toEqual([])
    await front(false)
    push(calls()); pushOpen('g1'); await settle(5_000)
    expect(badges).toEqual([2])
    leave()
  })

  it('a roster event with its seats moves the held seats where a whole read puts them, and reads nothing (@@@roster-delta)', async () => {
    const { heldRoster } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const joined = (n: number) => `2026-12-13T05:00:0${n}.5+00:00`
    const seat = (id: string, n: number, type = 'human', role = 'member') => [id, role, type, null, joined(n)]
    backend.rosters.set('g1', { v: 1, seats: [seat('me', 1), seat('dee', 2), seat('ann', 3), seat('cy', 5)] })
    const leave = lookAtRosters(['g1'])
    await settle(30_000)
    expect(heldRoster('me', 'g1')?.v).toBe(1)
    asked.length = 0
    // cy leaves; bob joins now; an archived agent comes back to the place it joined at; ann becomes an admin; dee leaves
    // and sits down again in one commit (a new joined_at).
    const came = (id: string, n: number, type: string, person?: Record<string, unknown>) => ({ user_id: id, type, left: false, role: 'member', listen_mode: type === 'agent' ? 'passive' : null,
      last_read_seq: 0, joined_seq: 1, joined_at: joined(n), ...(person ? { person } : {}) })
    push([{ channel: 'chat:g1:head', event: 'roster', payload: { chat_id: 'g1', v: 2, seats: [
      { ...came('ann', 3, 'human'), role: 'admin', joined_at: undefined }, came('bob', 7, 'human', { display_name: 'Bob' }), came('bot', 4, 'agent', { display_name: 'Bot', owner_user_id: 'ann' }),
      { user_id: 'cy', type: 'human', left: true }, came('dee', 8, 'human', { display_name: 'Dee' })] } }])
    await settle(30_000)
    // No roster read, and the people who came are not read by id: the event carried them.
    expect(asked.filter(({ name, ids }) => name === 'list_rosters' || ids?.includes('bob') || ids?.includes('bot'))).toEqual([])
    // The same room as a whole read answers it: seats in (joined_at, user_id) order.
    const whole = [seat('me', 1), seat('ann', 3, 'human', 'admin'), seat('bot', 4, 'agent'), seat('bob', 7), seat('dee', 8)]
    expect(heldRoster('me', 'g1')).toMatchObject({ v: 2, seats: whole.map(([user_id, role, type]) => ({ user_id, role, type })) })
    leave()
  })

  it.each([true, false])('the answer holds the next call but not yet my read, and that call itself comes after it (%s) or never: lit', async (comes) => {
    await front(false)
    push(calls()); pushOpen('g1'); await settle(3_000)
    push(calls()); pushOpen('g1'); await settle(60_000)
    backend.heldReads = []
    await front(true); await settle()
    expect(badges.at(-1)).toBe(0)
    await front(false)
    const said = calls()
    sockets.sockets.at(-1)!.fail('chat:g1:head')
    await settle(5_000)
    if (comes) { push(said); await settle() }
    expect(badges.at(-1)).toBe(2)
    for (const write of backend.heldReads) write()
    backend.heldReads = null
    await settle(5_000)
    expect(badges.at(-1)).toBe(2)
    await front(true); await settle()
    pushOpen('g1'); await settle()
    expect(badges.at(-1)).toBe(0)
  })

  it('the link was down too: back with it, read once what was missed is here', async () => {
    await front(false)
    goOffline()
    calls(); calls()
    await settle(60_000)
    goOnline()
    await settle(12_000)
    expect(loaded).toEqual(['m0', 'm1'])
    expect(badges).toEqual([0, 3])
    await front(true)
    await settle()
    expect(badges).toEqual([0, 3, 0])
    expect(readAll()).toBe(true)
  })
})

it('a list an older build stored, started without a network: it is drawn, and its conversation opens with the messages kept here', async () => {
  push(calls()); pushOpen('g1')
  await vi.waitFor(async () => { await settle(); expect(loaded).toEqual(['m0']) })
  harness.cleanup()
  await settle(2_000)
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  const factory = new IDBFactory()
  await olderDatabase(factory, 2, { chat: [{ accountId: 'me', id: 'g1', value: olderRow('g1', { next_message_seq: 2, last_read_seq: 1 }) }] })
  disk.adapter = await openLocalSyncDb(factory)
  backend.offline = true; sockets.reachable = 'refuses'
  loaded = []; badges.length = 0
  harness = createReactHarness()
  await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(List), createElement(Conversation)), { auth: { id: 'me' } })
  await vi.waitFor(async () => { await settle(); expect(loaded).toEqual(['m0']) })
  expect(shown).toMatchObject({ id: 'g1', last_message_preview: 'stored words' })
  expect(badges).toEqual([0])
  vi.unstubAllGlobals()
})
