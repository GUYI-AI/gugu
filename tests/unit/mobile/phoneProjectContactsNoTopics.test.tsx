// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { createReactHarness, unread } from '../../support/testHarness'

const topic = (id: string): ChatItem => ({
  id, kind: 'topic', status: 'active', name: `topic ${id}`, source_chat_id: 'g', created_at: '2026-10-01T00:00:00Z', last_message_at: null,
  last_message_preview: null, ...unread(0), pinned_message_id: null, last_read_seq: 0, next_message_seq: 0,
} as ChatItem)

vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/Avatar', () => ({ Avatar: () => null }))
const followLink = vi.hoisted(() => vi.fn())
vi.mock('@/lib/guguLinks', () => ({ followLink }))
vi.mock('@/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
const chatStore = { chats: [topic('t1'), topic('t2')], identitiesById: {} }
vi.mock('@/store/chatContext', () => ({
  useChatStore: () => chatStore,
  // The project's group avatar (#2600) reads its chat through a selector.
  useChatStoreSelect: <T,>(select: (store: typeof chatStore) => T) => select(chatStore),
}))
// Whose assistant is which agent (the retiredAssistant replica's reading): read, and none of these agents (or not read yet).
const mine = vi.hoisted(() => ({ reading: { state: 'value', value: { agentId: null, provisionDeviceId: null }, stale: false, error: null } as unknown }))
const refreshMyAssistant = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/retiredAssistant', async (importOriginal) => ({ ...(await importOriginal<object>()), useRetiredAssistant: () => mine.reading }))
vi.mock('@/store/contactsContext', () => ({
  useContactsStore: () => ({
    contacts: [{ id: 'agent-a', display_name: 'Coder', avatar: null, bio: null, type: 'agent', owner_user_id: 'me' }],
    groupChats: [{ id: 'g', member_user_ids: ['me', 'agent-a'] }],
  }),
}))

const { PhoneProjectContacts } = await import('../../../apps/desktop/src/mobile/partners/PhoneProjectContacts')

const session = (fields: Partial<SessionpageSessionSummary>): SessionpageSessionSummary =>
  ({ conversationId: 's', projectId: 'p', title: 's', harness: 'claude', runtime: 'acp', agentStatus: null, lastInteractedAt: null, supported: true, ...fields })

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); vi.restoreAllMocks() })

// owner 10-28:项目话题在「伙伴」里不该像会话一样成一条(同电脑 #602 侧栏项目下不再列话题);话题在群里顶上的页签里。
describe('phone project contacts', () => {
  const project = { key: 'g', chatId: 'g', name: 'gugu', createdAt: '2026-10-01T00:00:00Z', coverId: 'p', members: [{ deviceId: 'mac', localProjectId: 'p' }] }
  const sessions = [
    { deviceId: 'mac', session: session({ conversationId: 'old', title: 'old work', agent: { userId: 'agent-a' }, lastInteractedAt: '2026-10-01T00:00:00Z' }) },
    { deviceId: 'mac', session: session({ conversationId: 'new', title: 'fix login', agent: { userId: 'agent-a' }, lastInteractedAt: '2026-10-03T00:00:00Z' }) },
  ]

  it('lists the project group once and no topic rows', async () => {
    await harness.render(createElement(PhoneProjectContacts, { project, sessions, active: true, onBack: vi.fn(), onOpenGroup: vi.fn() }))
    const text = harness.container.textContent ?? ''
    expect(text).toContain('partners.groupChat')
    expect(text).not.toContain('topic t1')
    expect(text).not.toContain('topic t2')
  })

  it('opens the agent’s latest session in this project when its row is tapped', async () => {
    const onOpenGroup = vi.fn()
    await harness.render(createElement(PhoneProjectContacts, { project, sessions, active: true, onBack: vi.fn(), onOpenGroup }))
    const row = [...harness.container.querySelectorAll('[role="button"]')].find((node) => node.textContent?.includes('Coder')) as HTMLElement
    expect(row.textContent).toContain('fix login')
    await act(async () => { row.click() })
    expect(onOpenGroup).not.toHaveBeenCalled()
    // The one way a session is opened, with the machine it is on.
    expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'new', deviceId: 'mac' })
  })

  it('while who the assistant is is not read yet, the subtitle is a placeholder of its height (❌ drawn as an ordinary agent first)', async () => {
    mine.reading = { state: 'unknown' }
    try {
      await harness.render(createElement(PhoneProjectContacts, { project, sessions, active: true, onBack: vi.fn(), onOpenGroup: vi.fn() }))
      const row = [...harness.container.querySelectorAll('[role="button"]')].find((node) => node.textContent?.includes('Coder')) as HTMLElement
      expect(row.querySelector('[data-unknown]')).not.toBeNull()
      expect(row.textContent).not.toContain('fix login')
      expect(row.textContent).not.toContain('partners.assistant')
      mine.reading = { state: 'value', value: { agentId: 'agent-a', provisionDeviceId: null }, stale: false, error: null }
      await harness.render(createElement(PhoneProjectContacts, { project, sessions, active: true, onBack: vi.fn(), onOpenGroup: vi.fn() }))
      expect(row.isConnected ? row.textContent : '').toContain('partners.assistant')
    } finally {
      mine.reading = { state: 'value', value: { agentId: null, provisionDeviceId: null }, stale: false, error: null }
    }
  })

  it('who the assistant is, read before and read again failed: the 「助理」 line stays, the failure said with a retry', async () => {
    mine.reading = { state: 'value', value: { agentId: 'agent-a', provisionDeviceId: null }, stale: false, error: new Error('cloud unreachable'), retry: refreshMyAssistant }
    try {
      await harness.render(createElement(PhoneProjectContacts, { project, sessions, active: true, onBack: vi.fn(), onOpenGroup: vi.fn() }))
      expect(harness.container.textContent).toContain('partners.assistant')
      await act(async () => { (harness.container.querySelector('[data-refresh-failed] button') as HTMLButtonElement).click() })
      expect(refreshMyAssistant).toHaveBeenCalledOnce()
    } finally {
      mine.reading = { state: 'value', value: { agentId: null, provisionDeviceId: null }, stale: false, error: null }
    }
  })

  it('opens the project group with Enter when an agent has no session here', async () => {
    const onOpenGroup = vi.fn()
    followLink.mockClear()
    await harness.render(createElement(PhoneProjectContacts, { project, sessions: [], active: true, onBack: vi.fn(), onOpenGroup }))
    const row = [...harness.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .find((node) => node.textContent?.includes('Coder'))
    if (!row) throw new Error('Agent missing from project contacts')

    await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onOpenGroup).toHaveBeenCalledOnce()
    expect(followLink).not.toHaveBeenCalled()
  })
})
