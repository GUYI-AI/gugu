// @vitest-environment jsdom
// Group Topics uses the shared anchored menu; the sidebar keeps its own pinned order.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindRoomsFor } from '../../../support/rosterCells'
import { act, type ReactNode } from 'react'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { ChatAreaPanel } from '../../../../apps/desktop/src/components/ChatAreaPanel'
import { chat, createNode, createReactHarness, renderWithAppProviders, unread } from '../../../support/testHarness'
import { openImRepository, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { queryClient } from '../../../../apps/desktop/src/lib/replica'
import { captureOpenedChats } from '../../../support/openedChats'

const { getImRepositoryMock, pinChat, TOPICS } = vi.hoisted(() => ({
  getImRepositoryMock: vi.fn(),
  pinChat: vi.fn<(chatId: string, pinned: boolean) => Promise<void>>().mockResolvedValue(undefined),
  TOPICS: [
    { chat_id: 't1', name: '把登录页的报错改成中文并补上测试', source_message_id: 'm1', creator_user_id: 'user-1', last_message_at: null, message_count: 3, participant_count: 2, is_participant: true },
    { chat_id: 't2', name: '周报', source_message_id: 'm2', creator_user_id: 'user-1', last_message_at: null, message_count: 1, participant_count: 2, is_participant: true },
  ],
}))

vi.mock('../../../../apps/desktop/src/platform', () => import('../../../support/capacitorPlatformTestDouble'))
// A closing panel retained for its exit animation must not count as an open panel.
vi.mock('framer-motion', async (importOriginal) => ({
  ...await importOriginal<typeof import('framer-motion')>(),
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('../../../../apps/desktop/src/lib/topics', () => ({
  topicService: {
    createTopic: vi.fn(),
    listTopicsOfChat: vi.fn(async (chatId: string) => (chatId === 'g1' ? TOPICS : [])),
    getAgentFloodAdjustment: vi.fn(async () => null),
    undoAgentFloodAdjustment: vi.fn(async () => 0),
  },
}))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getChatFiles: vi.fn(async () => []),
    getMessages: vi.fn(async () => []),
    getGroupCollab: vi.fn(async () => ({
      snapshot: {
        scheduler: { chat_id: 'g1', paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '2026-09-29T00:00:00.000Z' },
        humans: [], agents: [], sessions: [],
      },
      identities: [],
    })),
    getOtherMembersReadSeqs: vi.fn(async () => ({})),
    getThreadMessages: vi.fn(async () => []),
    // The chat surface reads the viewer's authority from the server projection (group_info_as).
    getGroupChatSettings: vi.fn(async () => ({ id: 'g1', my_role: 'member', can_manage: false, can_dissolve: false, can_archive_topic: false, allow_member_invite: false })),
  },
}))

let harness: ReturnType<typeof createReactHarness>
let repository: AccountImRepository
let opened: ReturnType<typeof captureOpenedChats>

let unbindRooms = () => {}
beforeEach(async () => {
  unbindRooms = bindRoomsFor(['user-1'])
  queryClient.clear()
  harness = createReactHarness()
  opened = captureOpenedChats()
  repository = await openImRepository('user-1', { adapter: createMemoryLocalSyncDb() })
  pinChat.mockClear()
  getImRepositoryMock.mockReset()
  getImRepositoryMock.mockResolvedValue(repository)
})

afterEach(() => { unbindRooms();
  repository.close()
  harness.cleanup()
  opened.stop()
  queryClient.clear()
})

let topicRows: Record<string, Partial<ReturnType<typeof chat>>> = {}
async function render(chatId: string, mobile = true, kind: 'group' | 'dm' | 'topic' = 'group') {
  await renderWithAppProviders(harness, createNode(ChatAreaPanel, { activeTab: 'chats', mobile, hidden: false, openNonce: 0 }), {
    chat: {
      getImRepository: getImRepositoryMock,
      pinChat,
      activeChatId: chatId,
      activeChat: chat({ id: chatId, kind, name: '登录改版', ...(kind === 'topic' ? { source_chat_id: 'g1' } : {}) }),
      chats: TOPICS.map((topic) => chat({ id: topic.chat_id, kind: 'topic', source_chat_id: 'g1', name: topic.name, ...topicRows[topic.chat_id] })),
    },
  })
  await act(async () => { await Promise.resolve() })
}

const q = (selector: string) => [...harness.container.querySelectorAll<HTMLElement>(selector)].find(node => !node.closest('[data-testid=session-chat-panel].invisible')) ?? null
const tab = (id: string) => q(`[data-testid="phone-chat-tab-${id}"]`)

const topicsTrigger = () => q('[data-testid="phone-room-topics"]')
const topicsMenu = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"][role="menu"]')
const topicChoices = () => Array.from(topicsMenu()?.querySelectorAll<HTMLElement>('[data-testid="group-menu-topic"]') ?? [])
const choice = (id: string) => topicChoices().find(node => node.dataset.topicId === id)
const mainChoice = () => topicsMenu()?.querySelector<HTMLElement>('[data-testid="phone-room-main"]')

async function openTopics() {
  await vi.waitFor(() => expect(topicsTrigger()).not.toBeNull())
  expect(topicsTrigger()?.getAttribute('aria-haspopup')).toBe('menu')
  await act(async () => { topicsTrigger()!.click() })
  await vi.waitFor(() => expect(topicsMenu()).not.toBeNull())
  expect(topicsTrigger()?.getAttribute('aria-expanded')).toBe('true')
}

async function selectChoice(row: HTMLElement) {
  await act(async () => { row.click() })
  await vi.waitFor(() => expect(topicsMenu()).toBeNull())
  expect(topicsTrigger()?.getAttribute('aria-expanded')).toBe('false')
}

const pinAction = () => document.querySelector<HTMLElement>('[role="menuitem"][data-testid="conversation-row-pin"]')
const pinLabel = (wasPinned: boolean) => i18n.t(wasPinned ? 'chatList.unpin' : 'chatList.pin', { ns: 'messaging' })

async function openPinAction(id: string) {
  await act(async () => {
    choice(id)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  })
  expect(pinAction()).not.toBeNull()
  return pinAction()!
}

async function changePin(id: string, wasPinned: boolean) {
  const action = await openPinAction(id)
  expect(action.textContent?.trim()).toBe(pinLabel(wasPinned))
  await act(async () => { action.click() })
  await vi.waitFor(() => expect(pinAction()).toBeNull())
  expect(topicsMenu()).not.toBeNull()
}

describe('shared group topic navigation (#446, #837, #2797)', () => {
  it('phone: the anchored menu lists every topic while the group stays current', async () => {
    await render('g1')
    expect(q('[data-testid="phone-chat-tabs"]')).toBeNull()
    await openTopics()
    expect(q('[data-chat-area-header]')?.textContent).toContain('登录改版')
    expect(mainChoice()).toBeNull()
    expect(topicChoices().map(row => [row.dataset.topicId, row.getAttribute('aria-checked')])).toEqual([['t1', null], ['t2', null]])
    for (const topic of TOPICS) expect(choice(topic.chat_id)?.textContent).toContain(topic.name)
    expect(opened.chatIds).toEqual([])
  })

  it('phone: topics calling you precede ordinary unread topics, marked red with the call count; other unread is a grey dot', async () => {
    topicRows = { t1: unread(9, 0), t2: unread(27, 2) }
    try {
      await render('g1')
      await openTopics()
      expect(choice('t2')?.querySelector('.gg-chip[data-tone="danger"]')?.textContent).toBe('@2')
      expect(choice('t1')?.querySelector('.gg-chip[data-shape="dot"]:not([data-tone="danger"])')).not.toBeNull()
      expect(choice('t1')?.textContent).not.toContain('9')
      expect(topicChoices().map(node => node.dataset.topicId)).toEqual(['t2', 't1'])
    } finally { topicRows = {} }
  })

  it('reads and writes the shared topic pin without reordering the menu', async () => {
    topicRows = { t2: { is_pinned: true } }
    try {
      // The real store publishes is_pinned immediately to all views. Model that reply
      // without changing the topic's activity or smuggling a pin into its sort key.
      await pinChat.withImplementation(async (id, pinned) => {
        topicRows = { ...topicRows, [id]: { ...topicRows[id], is_pinned: pinned } }
      }, async () => {
        await render('g1')
        await openTopics()
        expect(topicChoices().map(row => row.dataset.topicId)).toEqual(['t1', 't2'])
        expect(topicsMenu()?.querySelector('button[data-slot="icon-button"]')).toBeNull()
        await changePin('t2', true)
        await changePin('t1', false)
        expect(pinChat.mock.calls).toEqual([['t2', false], ['t1', true]])
        expect(opened.chatIds).toEqual([])
        await render('g1')
        expect((await openPinAction('t1')).textContent?.trim()).toBe(pinLabel(true))
        expect(topicsMenu()).not.toBeNull()
        expect(topicChoices().map(row => row.dataset.topicId)).toEqual(['t1', 't2'])
      })
    } finally { topicRows = {} }
  })

  it('picking a topic opens it as the main conversation; inside it, Group chat opens the group', async () => {
    await render('g1')
    await openTopics()
    await selectChoice(choice('t1')!)
    expect(opened.chatIds).toEqual(['t1'])
    harness.cleanup()
    harness = createReactHarness()
    await render('t1', true, 'topic')
    await openTopics()
    expect(choice('t1')?.getAttribute('aria-checked')).toBe('true')
    expect(choice('t2')?.getAttribute('aria-checked')).toBe('false')
    expect(mainChoice()?.getAttribute('role')).toBe('menuitem')
    expect(mainChoice()?.textContent?.trim()).toBe(i18n.t('groupDetails.backToGroup', { ns: 'messaging' }))
    await selectChoice(mainChoice()!)
    expect(opened.chatIds).toEqual(['t1', 'g1'])
  })

  it('a group without topics still has the main conversation and Agent controls', async () => {
    await render('g2')
    expect(q('[data-testid="phone-room-agents"]')).not.toBeNull()
    await openTopics()
    expect(topicChoices()).toHaveLength(0)
    expect(mainChoice()).toBeNull()
    expect(topicsMenu()?.querySelector('[role="menuitem"][aria-disabled="true"]')?.textContent)
      .toContain(i18n.t('history.empty.topics', { ns: 'messaging' }))
    expect(q('[data-chat-area-header]')?.textContent).toContain('登录改版')
    expect(opened.chatIds).toEqual([])
  })

  it('desktop: no topic tab strip under the group head (pinning a topic only orders the inner sidebar)', async () => {
    await render('g1', false)
    await vi.waitFor(() => expect(q('[data-testid="session-chat-panel"]')).not.toBeNull())
    expect(q('[data-testid="phone-chat-tabs"]')).toBeNull()
    expect(tab('t1')).toBeNull()
    expect(q('[data-testid="phone-room-composer-controls"]')).toBeNull()
  })

  it('does not add room navigation to a direct message', async () => {
    await render('g1', true, 'dm')
    expect(q('[data-testid="phone-room-composer-controls"]')).toBeNull()
  })
})
