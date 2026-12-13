// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { asked, backend, counts, goOffline, goOnline, presenceAnswer, push, resetBackend, wait } from './account'

/** The agents on screen, over the document's real connection: what a channel that falls and stands again costs, and shows. */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/platform/desktopIpc', () => ({ desktopIpc: () => undefined }))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { followConnection } = await import('../../../../../apps/desktop/src/lib/connection')
const { getAgentPresenceSnapshot, setPresenceBusContext, subscribeAgentPresence, subscribeAgentPresenceChanges } = await import('../../../../../apps/desktop/src/lib/agentPresenceStore')

const EVENTS = 'gugu:user:me:events'
const drawn = () => ['a', 'b'].map(id => getAgentPresenceSnapshot(id)?.payload?.modelName)
let stops: Array<() => void> = []
beforeEach(async () => {
  resetBackend()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: 'me' }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  setPresenceBusContext({ currentUserId: 'me' })
  followConnection()
  stops = [subscribeAgentPresenceChanges('me'), ...['a', 'b'].map(id => subscribeAgentPresence(id, () => undefined))]
  await wait(2_000)
})
afterEach(async () => { for (const stop of stops) stop(); setPresenceBusContext({ currentUserId: null }); await wait(2_000); vi.useRealTimers() })

it('a start: looked at before their channel was answered, read once when it stands', () => {
  expect(drawn()).toEqual(['before', 'before'])
  expect(asked.map(({ ids }) => [...ids!].sort())).toEqual([['a', 'b']])
})

describe('a start on a connection that does not come about', () => {
  async function again(before: () => void, ms: number) {
    for (const stop of stops) stop()
    setPresenceBusContext({ currentUserId: null })
    await wait(2_000)
    before()
    counts(); sockets.sockets.length = 0
    setPresenceBusContext({ currentUserId: 'me' })
    stops = [subscribeAgentPresenceChanges('me'), ...['a', 'b'].map(id => subscribeAgentPresence(id, () => undefined))]
    await wait(ms)
  }
  it('the network swallows the handshake: given up after 10 s and tried again, and read once then', async () => {
    await again(() => { sockets.reachable = 'silent' }, 9_500)
    expect(counts()).toEqual({})
    await wait(1_000)
    expect(drawn()).toEqual(['before', 'before'])
    expect(counts()).toEqual({ get_agent_presence_batch: 1 })
    await wait(1_000)
    expect(sockets.sockets).toHaveLength(2)
    await wait(60_000)
    expect(counts()).toEqual({})
  })
  it('refused a connection, and refused the channel: read once, and once more when it does stand', async () => {
    await again(() => { sockets.reachable = 'refuses' }, 30_000)
    expect(counts()).toEqual({ get_agent_presence_batch: 1 })
    sockets.refused.add(EVENTS); sockets.reachable = 'yes'
    await wait(30_000)
    expect(counts()).toEqual({})
    await again(() => undefined, 30_000)
    expect(counts()).toEqual({ get_agent_presence_batch: 1 })
    sockets.refused.clear()
    await wait(31_000)
    expect(counts()).toEqual({ get_agent_presence_batch: 1 })
  })
})

it('an agent first looked at between the fall and the next answer: in that one batch', async () => {
  counts()
  sockets.sockets.at(-1)!.drop()
  await wait(100)
  stops.push(subscribeAgentPresence('c', () => undefined))
  await wait(12_000)
  expect(asked.map(({ ids }) => [...ids!].sort())).toEqual([['a', 'b', 'c']])
})

it('a push: the value it carries is drawn, and nothing is read', async () => {
  counts()
  backend.model = 'after'
  push([{ channel: EVENTS, event: 'agent_presence_changed', payload: { agent_user_ids: ['a'], presences: { a: presenceAnswer('a') } } }])
  await wait(1_000)
  expect(drawn()).toEqual(['after', 'before'])
  expect(counts()).toEqual({})
})

it('their channel falls alone, and the whole link: one batch when it stands again, and what changed meanwhile is drawn', async () => {
  counts()
  backend.model = 'after'
  sockets.sockets.at(-1)!.fail(EVENTS)
  await wait(5_000)
  expect(drawn()).toEqual(['after', 'after'])
  expect(counts()).toEqual({ get_agent_presence_batch: 1 })

  goOffline()
  backend.model = 'later'
  await wait(3_600_000)
  counts()
  expect(drawn()).toEqual(['after', 'after'])
  goOnline()
  await wait(12_000)
  expect(drawn()).toEqual(['later', 'later'])
  expect(counts()).toEqual({ get_agent_presence_batch: 1 })
})

it('a group of 2,500 agents entered, left and entered again: each is read once, 200 a request', async () => {
  counts()
  const members = Array.from({ length: 2_500 }, (_, n) => `member-${n}`)
  const enter = () => { const leave = members.map(id => subscribeAgentPresence(id, () => undefined)); return () => { for (const stop of leave) stop() } }
  let leave = enter()
  await wait(1_000)
  expect(counts()).toEqual({ get_agent_presence_batch: 13 })
  leave()
  await wait(1_000)
  leave = enter()
  await wait(1_000)
  expect(counts()).toEqual({})
  expect(getAgentPresenceSnapshot('member-0')?.payload?.modelName).toBe('before')
  leave()
})
