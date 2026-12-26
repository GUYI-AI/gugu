// @vitest-environment jsdom
// Banners and App packages through the whole list (Q970): the table says whether a push is a message's first, App
// packages take only that one, and every push reaches the alerts, which claim a banner once it is due (#4493's order).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backend, goOffline, goOnline, push, resetBackend, startAccount, wait } from './account'
import type { Sent } from './server'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const app = vi.hoisted(() => ({ active: false }))
vi.mock('../../../../../apps/desktop/src/lib/onScreenChat', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/onScreenChat')>(), isAppActive: () => app.active,
}))
vi.mock('../../../../../apps/desktop/src/lib/messages/chatNotificationFaces', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/messages/chatNotificationFaces')>(), readMyAliases: async () => ({ ann: 'Boss' }),
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { platform } = await import('../../../../../apps/desktop/src/platform')
const { subscribeMessageArrivals } = await import('../../../../../apps/desktop/src/lib/messageArrivals')
const { watchLiveCalls } = await import('../../../../../apps/desktop/src/lib/messages/liveCalls')

type Account = Awaited<ReturnType<typeof startAccount>>
let at: Account | null = null
let packages: string[] = []
let disk: ReturnType<typeof createMemoryLocalSyncDb>
let stopArrivals = (): void => undefined
const banners = vi.fn(async (_payload: unknown) => undefined)

beforeEach(async () => {
  app.active = false
  resetBackend()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  backend.server.add('g1', 'group'); backend.server.add('g2', 'group')
  vi.spyOn(platform, 'capabilities', 'get').mockReturnValue({ ...platform.capabilities, notifications: true, conversationNotifications: false })
  vi.spyOn(platform, 'showNotification').mockImplementation(banners)
  banners.mockClear()
  packages = []
  stopArrivals = subscribeMessageArrivals((_viewer, arrivals) => packages.push(...arrivals.map(a => a.id)))
  disk = createMemoryLocalSyncDb()
  at = await startAccount(disk, { alerts: true })
  await wait(1_000)
})
afterEach(async () => { stopArrivals(); await at?.stop(); at = null; await wait(2_000); vi.restoreAllMocks(); vi.useRealTimers() })

/** The same message as my own channel's call says it (named: I was @-ed). */
const callOf = ([head]: readonly Sent[]): Sent => {
  const p = head!.payload
  return { channel: 'user:me', event: 'call', payload: { chat_id: 'g1', reason: 'named', row: { id: p.message_id, seq: p.seq, is_whisper: false }, preview: p.preview } }
}
const calling = (calls: boolean): Sent[] => backend.server.message('g1', 'ann', true).map(sent => calls ? sent : { ...sent, payload: { ...sent.payload, calls: [] } })

describe('a banner per message, an App package per message', () => {
  it('Q970: muted when it first came, said again once unmuted: one banner', async () => {
    push(backend.server.settings('g1', { level: 'none' }))
    await wait()
    const sent = calling(true)
    push(sent)
    await wait()
    expect(banners).toHaveBeenCalledTimes(0)
    push(backend.server.settings('g1', { level: 'all' }))
    await wait()
    push(sent)
    await wait()
    expect(banners).toHaveBeenCalledTimes(1)
    expect(packages).toEqual([sent[0]!.payload.message_id])
  })

  // @@@live-calls: a whisper's content comes on my own channel only, so its live call is said from here.
  it('a whisper that calls me is a live call once, however often it is said', async () => {
    const live = vi.fn()
    const stop = watchLiveCalls(live)
    const sent = backend.server.message('g1', 'ann', true, true)
    push(sent); await wait()
    push(sent); await wait()
    stop()
    expect(live.mock.calls).toEqual([[[{ chatId: 'g1', seq: (sent[0]!.payload.row as { seq: number }).seq }]]])
  })

  it('the same unread push after restart rings again without a second App delivery', async () => {
    const sent = calling(true)
    const id = sent[0]!.payload.message_id
    push(sent); await wait()
    expect(banners).toHaveBeenCalledTimes(1)
    expect(packages).toEqual([id])
    await at!.stop()
    at = await startAccount(disk, { alerts: true })
    await wait(1_000)
    expect(at.row('g1')?.first_unread?.message_id).toBe(id)
    expect(banners).toHaveBeenCalledTimes(1)
    push(sent); await wait()
    expect(banners).toHaveBeenCalledTimes(2)
    expect(packages).toEqual([id])
  })

  it('what called on me while the link was down: one banner, for the newest, once', async () => {
    goOffline()
    await wait(1_000)
    backend.server.message('g1', 'ann', true)
    backend.server.message('g2', 'bob', true)
    const newest = backend.server.message('g1', 'ann', true)
    expect(banners).toHaveBeenCalledTimes(0)
    goOnline()
    await wait(60_000)
    expect(at!.row('g1')?.calls).toBe(2)
    expect(banners).toHaveBeenCalledTimes(1)
    // A tap on it opens that message (the banner carries which one it rang for).
    expect(banners.mock.calls[0]![0]).toMatchObject({ chatId: 'g1', messageId: newest[0]!.payload.message_id })
    // Another read of the same list says nothing again.
    await at!.account.refresh()
    await wait()
    expect(banners).toHaveBeenCalledTimes(1)
  })

  it('a message without a call, sent while the link was down, raises nothing', async () => {
    goOffline()
    await wait(1_000)
    backend.server.message('g1', 'ann', false)
    goOnline()
    await wait(60_000)
    expect(banners).toHaveBeenCalledTimes(0)
  })

  it('a person looking at the app gets no banner for what they missed', async () => {
    app.active = true
    goOffline()
    await wait(1_000)
    backend.server.message('g1', 'ann', true)
    goOnline()
    await wait(60_000)
    expect(banners).toHaveBeenCalledTimes(0)
  })

  it.each([
    ['its head without my call, then my call', false, 'head-first'],
    ['its head with my call, then my call', true, 'head-first'],
    ['my call, then its head', true, 'call-first'],
  ] as const)('%s: one banner, one package', async (_name, headCalls, order) => {
    const head = calling(headCalls), call = callOf(head)
    for (const sent of order === 'head-first' ? [head, [call]] : [[call], head]) { push(sent); await wait() }
    expect(banners).toHaveBeenCalledTimes(1)
    expect(packages).toEqual([head[0]!.payload.message_id])
  })
})

describe('the message card taken over at the first answer', () => {
  it('names a room\'s caller as I call them', async () => {
    const listed = vi.fn(async (..._args: unknown[]) => undefined)
    const before = platform.listChatNotifications
    platform.listChatNotifications = listed
    try {
      await at!.repository.putIdentities([{ id: 'ann', type: 'human', display_name: 'Ann' } as never])
      await at!.stop()
      backend.server.message('g1', 'ann', true)
      at = await startAccount(disk, { alerts: true })
      await wait(60_000)
      expect(listed.mock.calls.at(-1)?.[1]).toEqual([expect.objectContaining({ id: 'g1', author: 'Boss' })])
    } finally { platform.listChatNotifications = before }
  })
})
