// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { server as sockets } from '../../../../support/realtimeServer'
import { freshLink } from '../../../../support/freshLink'
import { createReactHarness, renderWithAppProviders } from '../../../../support/testHarness'
import { ME } from './server'
import { backend, counts, goOffline, goOnline, resetBackend, startAccount, wait } from './account'

/** The topic list of the group on screen, over the document's real connection: what tells of it is the group's head channel. */
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => (await import('./account')).supabaseMock())
vi.mock('../../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/readWriter')>(), writeRead: (await import('./account')).writeRead,
}))
vi.mock('../../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({}))

const { publishRendererSession } = await import('../../../../../apps/desktop/src/lib/sessionPublication')
const { createMemoryLocalSyncDb } = await import('../../../../../apps/desktop/src/lib/localSyncDb')
const { publishChatSummaries } = await import('../../../../../apps/desktop/src/lib/chatSummariesBridge')
const { useTopicsOfChat } = await import('../../../../../apps/desktop/src/hooks/useTopics')

let account: Awaited<ReturnType<typeof startAccount>>
let harness: ReturnType<typeof createReactHarness>
const topicReads = () => counts().list_topics_of_chat ?? 0
function Topics({ of }: { of: string }) { useTopicsOfChat(of); return null }
const show = (of: string) => renderWithAppProviders(harness, <Topics of={of} />, { auth: { id: ME } })

beforeEach(async () => {
  resetBackend(); freshLink()
  publishRendererSession('SIGNED_IN', { access_token: 't1', user: { id: ME }, expires_at: Math.floor(Date.now() / 1_000) + 360_000 } as never)
  backend.server.add('g1', 'group'); backend.server.add('g1/a', 'topic', 'g1'); backend.server.add('dm1', 'dm')
  account = await startAccount(createMemoryLocalSyncDb())
  await wait(2_000)
  publishChatSummaries(account.rows())
  harness = createReactHarness()
})
afterEach(async () => { harness.cleanup(); await account.stop(); await wait(2_000); vi.useRealTimers() })

async function breakAndReturn() {
  goOffline()
  await wait(60_000)
  topicReads()
  goOnline()
  await wait(30_000)
  return topicReads()
}

it('a group: read once when shown, and once on a return, when its head channel stands again', async () => {
  await show('g1')
  await wait(1_000)
  expect(topicReads()).toBe(1)
  expect(await breakAndReturn()).toBe(1)
  sockets.sockets.at(-1)!.fail('chat:g1:head')
  await wait(10_000)
  expect(topicReads()).toBe(1)
})

it('a private chat, of whose topics nothing tells: once when the link is back', async () => {
  await show('dm1')
  await wait(1_000)
  expect(topicReads()).toBe(1)
  expect(await breakAndReturn()).toBe(1)
})

it('keeps the same head across a group and its topic, then revalidates after leaving both', async () => {
  await show('g1')
  await wait(1_000)
  expect(topicReads()).toBe(1)
  await renderWithAppProviders(harness, <Topics key="topic" of="g1" />, { auth: { id: ME } })
  await wait(1_000)
  expect(topicReads()).toBe(0)
  await show('dm1')
  await wait(1_000)
  expect(topicReads()).toBe(1)
  await show('g1')
  await wait(1_000)
  expect(topicReads()).toBe(1)
})
