// @vitest-environment jsdom
// @@@head-gaps - cold review 6325589057: a topic I sit in, its line attached before my list's first row of it came, its
// group's gap before that too. My list's row tells the attached line its group, and the gap is paid then.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { backend, resetBackend, startAccount, wait } from './account'
import { ME } from './server'

vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const channel = await import('../../../../../apps/desktop/src/lib/conversationChannel')
const { createClock } = await import('../../../../../apps/desktop/src/lib/connection/clock')
type Ports = Parameters<typeof channel.attachConversationChannel>[3]

const TOPIC = 'g1/a', GROUP = 'g1'
let stopAccount: (() => Promise<void>) | null = null
beforeEach(() => {
  vi.useFakeTimers()
  resetBackend()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: ME }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  backend.server.add(GROUP, 'group'); backend.server.add(TOPIC, 'topic', GROUP)
})
afterEach(async () => { await stopAccount?.(); stopAccount = null; await wait(2_000); vi.useRealTimers() })

it('my list\'s first row of an attached topic tells its group, and a gap that came before is read once', async () => {
  const ports = {
    open: vi.fn(async () => ({ ev: 1, latestSeq: 1, room: { roster: 1, settings: 1, tasks: 1, announcements: 0 } })),
    land: vi.fn(async () => undefined), eventsSince: vi.fn(async () => ({ events: [], truncated: false })),
    read: vi.fn(), room: vi.fn(), failed: vi.fn(), current: vi.fn(),
    group: () => null, // my list holds no row of it yet
  }
  const line = channel.attachConversationChannel(TOPIC, ME, {
    listen: (() => () => undefined) as never, stands: () => true, onSettled: () => () => undefined,
    link: { breaks: () => 0, onLook: () => () => undefined }, clock: createClock(() => true),
  }, ports as unknown as Ports)
  await wait(0)
  channel.noteHeadGap(ME, GROUP) // its group's head channel had a gap; its group is not known here yet
  await wait(0)
  expect(ports.eventsSince).not.toHaveBeenCalled()
  const at = await startAccount(createMemoryLocalSyncDb())
  stopAccount = () => at.stop()
  await wait(2_000)
  expect(at.names()).toContain(TOPIC)
  expect(ports.eventsSince.mock.calls).toEqual([[1]])
  line.stop()
})
