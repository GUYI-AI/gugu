// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { asked, backend, counts, goOffline, goOnline, push, resetBackend, wait } from './account'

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

it('a start: once when looked at, once more when their channel first stands', () => {
  expect(drawn()).toEqual(['before', 'before'])
  expect(asked.map(({ ids }) => [...ids!].sort())).toEqual([['a', 'b'], ['a', 'b']])
})

it('a push: one read of the agent it names', async () => {
  counts()
  backend.model = 'after'
  push([{ channel: EVENTS, event: 'agent_presence_changed', payload: { agent_user_ids: ['a'] } }])
  await wait(1_000)
  expect(drawn()).toEqual(['after', 'before'])
  expect(asked.map(({ ids }) => ids)).toEqual([['a']])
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
