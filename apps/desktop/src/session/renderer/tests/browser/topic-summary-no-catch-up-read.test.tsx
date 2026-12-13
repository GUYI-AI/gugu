import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { openTestImRepository } from '../../../../../../../tests/support/openTestImRepository'
import { bindRoomsFor } from '../../../../../../../tests/support/rosterCells'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble') }))
// The group's topic list says the open topic has a newer message than its window's tail (a thread reply moves it too).
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => [{
  chat_id: 'topic-1', name: 'Plans', source_message_id: 'source', creator_user_id: 'mate', last_message_at: '2026-11-25T09:00:00Z',
  message_count: 2, participant_count: 2, is_participant: true,
}]) } }))

// mac1 (0be9c618, bde16c08): a message in the open topic was drawn within 33 ms, then a page of messages_view and its three
// overlay reads followed it. The open topic's messages come on its own channel, which every reader of it joins: a newer
// summary reads nothing for the line.
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })
const frames = (n: number) => new Promise<void>((resolve) => { const step = (k: number) => k <= 0 ? setTimeout(resolve) : requestAnimationFrame(() => step(k - 1)); step(n) })

it('an open topic whose summary is newer than its window reads nothing for its line', async () => {
  await page.viewport(1100, 800)
  harness = createReactHarness()
  const repository = await openTestImRepository('owner')
  onTestFinished(bindRoomsFor('owner', ['mate']))
  const room = chat({ id: 'topic-1', kind: 'topic', name: 'Plans', source_chat_id: 'group-1' })
  const messages = [message({ id: 'm1', seq: 1, chat_id: room.id, sender_user_id: 'mate', content: 'hello', created_at: '2026-11-25T08:00:00Z' })]
  const refreshMessages = vi.fn(async () => {})
  await renderWithAppProviders(harness, <div style={{ height: 760, display: 'flex', flexDirection: 'column' }}><ChatAreaPanel /></div>, {
    auth: { id: 'owner' },
    chat: { chats: [room, chat({ id: 'group-1', kind: 'group', name: 'Team' })], activeChat: room, activeChatId: room.id, messages, refreshMessages,
      loadingMessages: false, getImRepository: async () => repository,
      identitiesById: { owner: displayIdentity('owner', { display_name: 'Owner' }), mate: displayIdentity('mate', { display_name: 'Mate' }) } },
  })
  for (let i = 0; i < 20 && !document.querySelector('[data-msg-id="m1"]'); i++) await frames(2)
  expect(document.querySelector('[data-msg-id="m1"]')).not.toBeNull()
  await frames(10)
  expect(refreshMessages).not.toHaveBeenCalled()
})
