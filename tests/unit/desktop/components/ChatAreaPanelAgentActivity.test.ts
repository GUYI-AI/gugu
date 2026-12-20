// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindRosters } from '../../../../apps/desktop/src/lib/rosterChanges'
import type { Roster } from '../../../../apps/desktop/src/lib/sync/listAnswers'
import { bindRoomsFor, bindTestRosters } from '../../../support/rosterCells'
import { readComposer } from '../../../support/composerEditor'
import { act, createElement } from 'react'
import { SupportContext } from '@/features/support/supportContext'
import type { CustomerSupport } from '@/features/support/customerSupport'
import { ChatAreaPanel } from '../../../../apps/desktop/src/components/ChatAreaPanel'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import type { Device, MessageItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { chat, clickElement, createNode, createReactHarness, device as testDevice, displayIdentity, fireContextMenu, message as messageItem, renderWithAppProviders } from '../../../support/testHarness'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import { openImRepository, provideImRepositoryOpener, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { DevicesContext, type DevicesContextValue } from '../../../../apps/desktop/src/store/devicesContext'
import { announceRoomChange } from '../../../../apps/desktop/src/lib/roomChanges'
import { announceRosterChanges } from '../../../../apps/desktop/src/lib/rosterChanges'
import { presentationOfDisplayStatus } from '../../../support/agentDisplayStatusTestDouble'
import { captureOpenedChats } from '../../../support/openedChats'
import { InitialResizeObserver } from '../../../support/initialResizeObserver'
import type { ChatContextValue } from '../../../../apps/desktop/src/store/chatContext'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'



// @@@store-status-mock - Overridable so tests can flip the store's reported status independently of the
const presenceMock = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'working' | 'offline' | 'removed',
  recentActions: [] as string[],
  lastActionAt: null as string | null,
}))

// @@@1506 - group running status is presence-driven (GroupAgentStatusBar reads groupCollab agents +
// useAgentDisplayStatuses). Overridable so the group test can stand up a running agent.
const groupMock = vi.hoisted(() => ({
  agents: [] as unknown[],
  statuses: {} as Record<string, string>,
}))

const { getImRepositoryMock } = vi.hoisted(() => ({ getImRepositoryMock: vi.fn() }))

function devicesStore(devices: Device[]): DevicesContextValue {
  return {
    devices,
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    listBoundAgents: vi.fn(async () => []),
  }
}

const topicServiceMock = vi.hoisted(() => ({
  createTopic: vi.fn(async () => ({
    chat_id: 'topic-1', public_id: 9001, name: '登录超时这个问题到底怎么修',
    source_chat_id: 'chat-1', source_message_id: 'msg-1', creator_user_id: 'me',
  })),
  listTopicsOfChat: vi.fn(async () => []),
  getAgentFloodAdjustment: vi.fn(async () => null),
  undoAgentFloodAdjustment: vi.fn(async () => 0),
}))
vi.mock('../../../../apps/desktop/src/lib/topics', () => ({ topicService: topicServiceMock }))
// The composer previews who a draft would notify (preview_message_notifications); this test is about agent placement.
vi.mock('../../../../apps/desktop/src/components/chat/useComposerNotification', () => ({ useComposerNotification: () => ({ preview: null, status: null }) }))


vi.mock('../../../../apps/desktop/src/platform', () => import('../../../support/capacitorPlatformTestDouble'))

vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    // @@@5856 话题分栏是**另一条 chat**,它自己拉自己的消息 —— 所以这份 mock 必须给 getMessages,
    // 否则分栏一挂载就抛(而抛出的位置在 effect 里,表现成「面板没出来」,很容易误读成入口没接上)。
    getMessages: vi.fn(async () => []),
    // The chat surface reads the viewer's authority from the server projection (group_info_as).
    getGroupChatSettings: vi.fn(async () => ({ id: 'chat-1', my_role: 'member', can_manage: false, can_dissolve: false, can_archive_topic: false, allow_member_invite: false })),
  },
}))

vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => ({
  useAgentDisplayStatus: () => ({
    status: presenceMock.status,
    // @@@agent-engine (#994b) - parsed presence payload 恒带 deviceId(位置) + agentType(引擎)；header 据此拼「状态 · 本机 · Claude Code」。
    presence: { presentation: presentationOfDisplayStatus(presenceMock.status), payload: { deviceId: 'device-1', agentType: 'claude-code', recentActions: presenceMock.recentActions, lastActionAt: presenceMock.lastActionAt, updatedAt: new Date().toISOString() } },
    waking: false,
    wake: vi.fn(),
    opening: false,
    openRuntime: vi.fn(),
  }),
  useAgentDisplayStatuses: () => groupMock.statuses,
  useAgentRecentActivity: () => ({}),
}))

let harness: ReturnType<typeof createReactHarness>
let repository: AccountImRepository
let withdrawOpener = () => {}

// Who sits in a room: the agents of the case, or me alone.
const rostersRead = vi.fn((chatId: string): Roster => ({ chat_id: chatId, v: 1, seats: groupMock.agents.length
  ? groupMock.agents.map(agent => ({ user_id: (agent as { id: string }).id, role: 'member', type: 'agent', listen_mode: null, joined_seq: 0, last_read_seq: 0 }))
  : [{ user_id: 'user-1', role: 'member', type: 'human', listen_mode: null, joined_seq: 0, last_read_seq: 0 }] }))
let unbindRooms = () => {}
beforeEach(async () => {
  unbindRooms = bindTestRosters('user-1', rostersRead, true)
  harness = createReactHarness()
  presenceMock.status = 'idle'
  presenceMock.recentActions = []
  presenceMock.lastActionAt = new Date().toISOString()
  groupMock.agents = []
  groupMock.statuses = {}
  repository = await openImRepository('user-1', { adapter: createMemoryLocalSyncDb() })
  // The chat provider offers its opener to readers outside it (@@@one-opener).
  withdrawOpener = provideImRepositoryOpener('user-1', { open: async () => repository, now: () => repository })
  getImRepositoryMock.mockReset()
  getImRepositoryMock.mockResolvedValue(repository)
})

afterEach(() => { unbindRooms(); withdrawOpener()
  repository.close()
  harness.cleanup()
})

describe('ChatAreaPanel agent activity placement', () => {
  // @@@1506 - owner: running 状态轻量浮动文字、在输入框上方（不再是消息列表内的最后一行 #1102）。
  // DM 的「运行中」从 in-list 移到 composer 上方的 agent-running-status 浮动条；流式正文仍留消息流。
  // 它显不显、显什么,只看那张 agent 表说这个 agent 在不在跑 —— ❌ 没有第二个来源可以让它单独亮或单独灭。
  // Owned agents open their task page before reaching here; an agent DM that still arrives (another owner's
  // agent from before #509) is an ordinary IM conversation.
  it('shows an agent DM that reaches the chat surface as an ordinary IM list', async () => {
    await renderChatArea({ activeChat: chat({ id: 'chat-1', kind: 'dm', name: 'Agent', peer_user_id: 'agent-1' }), peerType: 'agent', messages: [mineMessage({})] })
    expect(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.chatMessageList}"]`)).not.toBeNull()
  })

  // 对话头的名字与对话列表、⌘K 面板、「来自 X」同一个函数(chatDisplayName):私聊写对方,备注优先。
  it('names the chat header the way chatDisplayName names the chat', async () => {
    const dm = chat({ id: 'chat-1', kind: 'dm', name: 'Wei Zhang', peer_user_id: 'peer-1', peer_alias: '阿威' })
    await renderChatArea({ activeChat: dm, messages: [] })
    const header = harness.container.querySelector('[data-chat-area-header]')
    expect(chatDisplayName(dm, 'Wei Zhang')).toBe('阿威')
    expect(header?.textContent).toContain(chatDisplayName(dm, 'Wei Zhang'))
  })

  // One row on every device (#951): my agents lead the visible row, the rest sit behind +N, all still mention targets.
  it('prioritizes my agents in the one-row strip and keeps every mention target behind +N (#6008)', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360)
    const pill = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.rtb-more') ? 32 : this.matches('[data-message-preview-trigger]') ? 100 : 0
    })
    groupMock.agents = ['other-1', 'other-2', 'mine-1', 'mine-2', 'mine-3', 'mine-4', 'mine-idle'].map((id) => ({
      id, display_name: id, type: 'agent', role: 'member', account_status: 'active', avatar: null, email: null,
      owner_user_id: id.startsWith('mine-') ? 'user-1' : 'user-2',
    }))
    groupMock.statuses = {
      'other-1': 'working', 'other-2': 'working', 'mine-1': 'working', 'mine-2': 'working',
      'mine-3': 'working', 'mine-4': 'working', 'mine-idle': 'idle',
    }
    vi.stubGlobal('ResizeObserver', InitialResizeObserver)
    await renderChatArea({ activeChat: chat({ id: 'chat-1', kind: 'group', name: 'Team' }), messages: [] })

    try {
      const runningBar = harness.container.querySelector('[data-testid="group-agent-running-status"]')!
      const names = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector), (node) => node.querySelector('.rtb-nm')!.textContent)
      // 360px fits three 100px pills plus +N.
      expect(Array.from(runningBar.querySelectorAll<HTMLElement>('.rtb-bar > [data-message-preview-trigger]')).filter((node) => !node.hasAttribute('data-folded')).map((node) => node.querySelector('.rtb-nm')!.textContent)).toEqual(['mine-1', 'mine-2', 'mine-3'])
      expect(runningBar.querySelector('.rtb-more')?.textContent).toBe('+3')
      await clickElement(runningBar.querySelector<HTMLButtonElement>('.rtb-more')!)
      const panel = document.body.querySelector('.rtb-ov')!
      expect(Array.from(panel.querySelectorAll('[role="group"]'), (group) => [group.getAttribute('aria-label'), names(group, '[data-message-preview-trigger]')])).toEqual([['我的', ['mine-4']], ['其他人的', ['other-1', 'other-2']]])
      await clickElement(panel.querySelector<HTMLButtonElement>('[data-message-preview-trigger="mine-4"]')!)
      expect(readComposer(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.chatComposer}"]`))).toContain('@mine-4')
    } finally {
      width.mockRestore()
      pill.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it.each([
    ['pending', {}, 'active'],
    ['offline', { 'agent-1': 'offline' }, 'active'],
    ['removed', { 'agent-1': 'removed' }, 'removed'],
    ['working', { 'agent-1': 'working' }, 'active'],
    ['parked', { 'agent-1': 'parked' }, 'active'],
    ['needs_user', { 'agent-1': 'needs_user' }, 'active'],
    ['error', { 'agent-1': 'error' }, 'active'],
  ] as Array<[string, Record<string, string>, string]>)('[immediate] keeps only the member icon and count for %s group status', async (_status, statuses, accountStatus) => {
    groupMock.agents = [{ id: 'agent-1', display_name: 'Status Bot', type: 'agent', role: 'member', account_status: accountStatus, avatar: null, email: null }]
    groupMock.statuses = statuses

    await renderChatArea({
      activeChat: chat({ id: 'chat-1', kind: 'group', name: 'Ops' }),
      messages: [],
    })

    const members = harness.container.querySelector<HTMLButtonElement>(`[data-testid="${AUTOMATION_TEST_IDS.chatHeaderMembersButton}"]`)!
    expect(members).not.toBeNull()
    expect(members.textContent).toBe('1')
    expect(members.querySelectorAll('svg')).toHaveLength(1)
    expect(members.querySelector('[data-agent-display-status]')).toBeNull()
    expect(members.getAttribute('aria-label')).toBe('成员列表')
    expect(members.title).toBe('成员列表')
  })

  // open-flicker CH1: before the roster is read the header drew「0」and then jumped to the real count.
  it('draws the member count as a placeholder until the roster is read, never 0', async () => {
    unbindRooms(); unbindRooms = bindRosters('user-1', { failed: () => false, get: () => undefined, look: () => () => undefined, read: () => new Promise(() => {}), stop: () => undefined })
    await renderWithAppProviders(harness, createNode(ChatAreaPanel, {}), {
      chat: { getImRepository: getImRepositoryMock, activeChatId: 'chat-unread', activeChat: chat({ id: 'chat-unread', kind: 'group', name: 'Ops' }), messages: [] },
    })
    const members = harness.container.querySelector<HTMLButtonElement>(`[data-testid="${AUTOMATION_TEST_IDS.chatHeaderMembersButton}"]`)!
    expect(members.textContent).toBe('')
    expect(members.querySelector('[data-unknown]')).not.toBeNull()
  })

  it('reloads group collab when the same chat is reopened on mobile (openNonce bump) (#461)', async () => {
    const groupChat = chat({ id: 'chat-1', kind: 'group', name: 'Ops' })
    rostersRead.mockClear()

    await renderWithAppProviders(harness, createNode(ChatAreaPanel, { openNonce: 0 }), {
      chat: { createTopic: topicServiceMock.createTopic, getImRepository: getImRepositoryMock, activeChatId: 'chat-1', activeChat: groupChat, messages: [] },
    })
    const before = rostersRead.mock.calls.length
    expect(before).toBeGreaterThanOrEqual(1)

    // Reopening the SAME chat on mobile bumps openNonce without changing activeChatId — the reset clears the
    // collab snapshot, so the load effect must refire to refill it (the #461 asymmetry this guards).
    await renderWithAppProviders(harness, createNode(ChatAreaPanel, { openNonce: 1 }), {
      chat: { createTopic: topicServiceMock.createTopic, getImRepository: getImRepositoryMock, activeChatId: 'chat-1', activeChat: groupChat, messages: [] },
    })
    expect(rostersRead.mock.calls.length).toBeGreaterThan(before)
  })

  it('coalesces a burst of collab triggers into a single refetch (#597)', async () => {
    // A group-open used to fire one full read PER trigger, storming the backend. They now funnel through one
    // coalesced settle-delayed refetch: a whole burst of the room's settings moving collapses to ONE extra drawing.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      rostersRead.mockClear()

      await renderWithAppProviders(harness, createNode(ChatAreaPanel, { openNonce: 0 }), {
        chat: { createTopic: topicServiceMock.createTopic, getImRepository: getImRepositoryMock, activeChatId: 'chat-1', activeChat: chat({ id: 'chat-1', kind: 'group', name: 'Ops' }), messages: [] },
      })
      const afterOpen = rostersRead.mock.calls.length
      expect(afterOpen).toBeGreaterThanOrEqual(1)

      for (const v of [1, 2, 3, 4]) announceRoomChange('owner-1', 'chat-1', 'settings', v)
      // Nothing fires synchronously — the coalesce holds a single pending refetch.
      expect(rostersRead.mock.calls.length).toBe(afterOpen)

      await vi.advanceTimersByTimeAsync(350)
      // The entire burst collapsed into exactly one refetch.
      expect(rostersRead.mock.calls.length).toBe(afterOpen + 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads topic settings when my seat in the source group moves, ignoring other groups and other seats', async () => {
    unbindRooms(); unbindRooms = bindRoomsFor('viewer-1')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const subscribeAccountRevision = () => () => undefined
      await renderWithAppProviders(harness, createNode(ChatAreaPanel, {}), {
        auth: { id: 'viewer-1' },
        chat: { getImRepository: getImRepositoryMock, subscribeAccountRevision, setActiveChatId: vi.fn(), activeChatId: 'topic-1', activeChat: chat({ id: 'topic-1', kind: 'topic', source_chat_id: 'source-1' }), messages: [] },
      })
      const settings = vi.mocked(chatService.getGroupChatSettings)
      const before = settings.mock.calls.length
      await act(async () => {
        announceRosterChanges('viewer-1', [{ chatId: 'other-group', memberId: 'viewer-1', left: false }])
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(settings).toHaveBeenCalledTimes(before)
      await act(async () => {
        announceRosterChanges('viewer-1', [{ chatId: 'source-1', memberId: 'another-user', left: false }])
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(settings).toHaveBeenCalledTimes(before)
      await act(async () => {
        announceRosterChanges('viewer-1', [{ chatId: 'source-1', memberId: 'viewer-1', left: false }])
        await vi.advanceTimersByTimeAsync(350)
      })
      expect(settings).toHaveBeenCalledTimes(before + 1)
      expect(settings).toHaveBeenLastCalledWith('topic-1')
    } finally { vi.useRealTimers() }
  })

  it('uses public Gugu numbers in direct chat message profile popovers', async () => {
    await renderWithAppProviders(
      harness,
      createNode(ChatAreaPanel, {}),
      {
        auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner', gugu_number: 100001 },
        chat: {
          activeChatId: 'chat-1',
          activeChat: chat({
            id: 'chat-1',
            kind: 'dm',
            name: 'Peer Public',
            peer_user_id: 'peer-1',
            avatar: 'https://db.example/storage/v1/object/public/avatars/fixture-owner.fixture-agent.png',
          }),
          messages: [
            messageItem({
              id: 'msg-owner', sender_user_id: 'owner-1', content: 'owner', is_mine: true, seq: 1,
            }),
            messageItem({
              id: 'msg-peer', sender_user_id: 'peer-1', content: 'peer', is_mine: false, seq: 2,
            }),
          ],
          identitiesById: {
            'owner-1': displayIdentity('owner-1', { display_name: 'Owner', gugu_number: 100001 }),
            'peer-1': displayIdentity('peer-1', { display_name: 'Peer Public', gugu_number: 100222 }),
          },
        },
      },
    )

    const ownAvatar = document.body.querySelector('[data-message-sender-id="owner-1"]') as HTMLButtonElement | null
    expect(ownAvatar).not.toBeNull()
    await clickElement(ownAvatar!)
    expect(document.body.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.messageAvatarProfileMenu}"]`)?.textContent).toContain('100001')

    await clickElement(ownAvatar!)
    const peerAvatar = document.body.querySelector('[data-message-sender-id="peer-1"]') as HTMLButtonElement | null
    expect(peerAvatar).not.toBeNull()
    await clickElement(peerAvatar!)
    expect(document.body.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.messageAvatarProfileMenu}"]`)?.textContent).toContain('100222')
  })
})

async function renderChatArea({ support = null, ...chatState }: {
  support?: CustomerSupport | null
  memberReadSeqs?: Record<string, number>
  retrySend?: ChatContextValue['retrySend']
  activeChat: ReturnType<typeof chat>
  messages: MessageItem[]
  messagesError?: Error | null
  loadingMessages?: boolean
  refreshMessages?: (chatId?: string) => Promise<void>
  activeChatId?: string
  setActiveChatId?: ChatContextValue['setActiveChatId']
  mobile?: boolean
  peerType?: 'agent' | 'human'
}, devices: Device[] = [testDevice('device-1', [], { is_current_device: true })], contacts?: ContactUser[]) {
  const peerId = chatState.activeChat.peer_user_id
  const identitiesById = Object.fromEntries([
    ['user-1', displayIdentity('user-1', { display_name: 'User' })],
    ...(peerId ? [[peerId, displayIdentity(peerId, { type: chatState.peerType ?? 'human', display_name: chatState.activeChat.name, avatar: chatState.activeChat.avatar ?? null })] as const] : []),
    ...(groupMock.agents as Array<{ id: string; display_name: string; avatar?: string | null; owner_user_id?: string | null }>).map((agent) => [agent.id, displayIdentity(agent.id, { type: 'agent', display_name: agent.display_name, avatar: agent.avatar ?? null, owner_user_id: agent.owner_user_id === undefined ? 'user-1' : agent.owner_user_id })] as const),
  ])
  await renderWithAppProviders(
    harness,
    createElement(
      DevicesContext.Provider,
      { value: devicesStore(devices) },
      createElement(SupportContext.Provider, { value: support }, createNode(ChatAreaPanel, { mobile: chatState.mobile })),
    ),
    {
      chat: {
        createTopic: topicServiceMock.createTopic, getImRepository: getImRepositoryMock,
        identitiesById,
        activeChatId: 'chat-1',
        ...chatState,
      },
      ...(contacts ? { contacts: { contacts } } : {}),
    },
  )
}

describe('direct message controls', () => {
  const activeChat = chat({ peer_user_id: 'agent-1' })
  const support = { serviceId: 'agent-1', chatId: activeChat.id, questions: [] }
  const message = mineMessage({ wakes: ['agent-1'] })

  it.each([
    { title: 'the verified service', access: support, visible: false },
    { title: 'an ordinary DM', access: { ...support, chatId: 'another' }, visible: true },
    { title: 'a customer outside the trial', access: null, visible: true },
  ])('shows receipts and topic creation according to the peer for $title', async ({ access, visible }) => {
    await renderChatArea({ activeChat, support: access, peerType: 'agent', memberReadSeqs: { 'agent-1': 0 }, messages: [message] })
    expect(!!harness.container.querySelector('[data-testid="message-read-receipt"]')).toBe(visible)
    const target = harness.container.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.messageBubbleActionTarget}"]`)!
    await fireContextMenu(target)
    const actions = Array.from(document.body.querySelectorAll('[role="menuitem"]'), item => item.textContent?.trim())
    expect(actions.length).toBeGreaterThan(0)
    expect(actions.includes('开话题')).toBe(visible)
  })

  it('keeps sending and retry available in a service DM', async () => {
    const retrySend = vi.fn()
    await renderChatArea({ activeChat, support, retrySend, peerType: 'agent', messages: [
      mineMessage({ id: 'failed', seq: -1, local_send_state: 'failed', local_send_retryable: true }),
      mineMessage({ id: 'sending', seq: -1, local_send_state: 'sending' }),
    ] })
    expect(harness.container.querySelector('[data-send-state="sending"]')).not.toBeNull()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="message-send-failed"]')!)
    await clickElement(document.querySelector<HTMLElement>('[data-testid="message-send-retry"]')!)
    expect(retrySend).toHaveBeenCalledExactlyOnceWith('failed')
  })
})

function mineMessage(overrides: Partial<MessageItem>): MessageItem {
  return messageItem({
    id: 'msg-1',
    sender_user_id: 'user-1',
    created_at: '2026-05-09T00:00:09.000Z',
    is_mine: true,
    ...overrides,
  })
}

// #7199 读不出来 ≠ 没聊过:这条线这次没读出来(读库报错)时,消息区说读不到 + 原因 + 重试,❌ 落进首次对话欢迎页。
describe('消息读失败', () => {
  const agentChat = () => chat({ id: 'chat-1', kind: 'dm', name: 'E2E Agent', avatar: null, peer_user_id: 'agent-1' })

  it('首屏读消息先显示读取状态，失败后给重试；缓存中的消息继续可见', async () => {
    await renderChatArea({ activeChat: agentChat(), messages: [], loadingMessages: true })
    expect(harness.container.querySelector('[role="status"]')?.textContent).toContain('正在读取消息')
    expect(harness.container.querySelector('[data-testid="chat-load-failed"]')).toBeNull()

    const refreshMessages = vi.fn(async () => {})
    await renderChatArea({ activeChat: agentChat(), messages: [], loadingMessages: false, messagesError: new Error('deadline'), refreshMessages })
    expect(harness.container.querySelector('[role="status"]')).toBeNull()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="chat-load-retry"]')!)
    expect(refreshMessages).toHaveBeenCalledWith('chat-1')

    await renderChatArea({ activeChat: agentChat(), messages: [mineMessage({ content: '保留已读到的消息' })], loadingMessages: true })
    expect(harness.container.textContent).toContain('保留已读到的消息')
    expect(harness.container.textContent).not.toContain('正在读取消息')
  })

  it('一行都没有:占满列表说读不到与重试,原文收在「查看详情」里;欢迎页不出现;点重试按这条线重读', async () => {
    const refreshMessages = vi.fn(async () => {})
    await renderChatArea({ activeChat: agentChat(), messages: [], messagesError: new Error('column messages_view.sent_by_agent does not exist'), refreshMessages })

    const failure = harness.container.querySelector('[data-testid="chat-load-failed"]')
    expect(failure).not.toBeNull()
    expect(failure?.getAttribute('data-inline')).toBeNull()
    expect(failure?.textContent).toContain('无法加载聊天记录')
    expect(failure?.textContent, '原文默认不摆给人看').not.toContain('sent_by_agent')
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="chat-load-details-toggle"]')!)
    expect(harness.container.querySelector('[data-testid="chat-load-details"]')?.textContent).toContain('sent_by_agent')
    expect(harness.container.querySelector('[data-testid="agent-first-conversation-empty"]')).toBeNull()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="chat-load-retry"]')!)
    expect(refreshMessages).toHaveBeenCalledWith('chat-1')
  })

  it('手上已有行(缓存):已读到的照常画,列表上方压一条读不到 + 重试', async () => {
    await renderChatArea({ activeChat: agentChat(), messages: [mineMessage({ id: 'm-1', content: '早' })], messagesError: new Error('network down') })

    const failure = harness.container.querySelector('[data-testid="chat-load-failed"]')
    expect(failure?.getAttribute('data-inline')).toBe('true')
    expect(harness.container.textContent).toContain('早')
  })

  it('zero human messages does not show an agent welcome page', async () => {
    await renderChatArea({ activeChat: agentChat(), messages: [], messagesError: null })
    expect(harness.container.querySelector('[data-testid="chat-load-failed"]')).toBeNull()
    expect(harness.container.querySelector('[data-testid="agent-first-conversation-empty"]')).toBeNull()
  })

})

// @@@1318 群聊去 thread（thread=session 仅私聊）：群聊不渲染 thread 入口，私聊不变。
describe('#1318 群聊去 thread', () => {
  it('群聊不渲染 thread subtab「新建话题」入口', async () => {
    await renderChatArea({
      activeChat: chat({ id: 'chat-1', kind: 'group', name: 'Team' }),
      messages: [mineMessage({})],
    })
    expect(harness.container.querySelector('[aria-label="新建话题"]')).toBeNull()
  })

  it('私聊(agent DM)不渲染 generic thread subtab「新建话题」入口', async () => {
    await renderChatArea({
      activeChat: chat({ id: 'chat-1', kind: 'dm', name: 'Agent' }),
      messages: [mineMessage({})],
    })
    expect(harness.container.querySelector('[aria-label="新建话题"]')).toBeNull()
  })
})

// @@@5856 话题入口在消息 ⋯ 菜单;开出来是**分栏**,不是切走(product spec)。
// 这一条是整条链路唯一的真渲染判据:菜单项 → 建话题 → 右侧分栏出现 → 主时间线仍在。
describe('#5856 从一条消息开话题', () => {
  it('消息 ⋯ 菜单「开话题」建出话题,并把它换成主会话', async () => {
    await renderChatArea({
      activeChat: chat({ id: 'chat-1', kind: 'group', name: 'Team' }),
      messages: [mineMessage({ id: 'msg-1' })],
    })

    // 顶栏没有「新建话题」——话题必须有来源,❌ 不能凭空建。
    expect(harness.container.querySelector('[aria-label="新建话题"]')).toBeNull()

    const actionTarget = harness.container.querySelector(
      `[data-testid="${AUTOMATION_TEST_IDS.messageBubbleActionTarget}"]`,
    ) as HTMLElement | null
    expect(actionTarget).not.toBeNull()
    await fireContextMenu(actionTarget!)

    const openTopicItem = Array.from(document.body.querySelectorAll('*')).find(
      (el): el is HTMLElement => el instanceof HTMLElement && el.textContent?.trim() === '开话题',
    )
    expect(openTopicItem).toBeTruthy()
    const opened = captureOpenedChats()
    await clickElement(openTopicItem!)
    opened.stop()

    // 建立是一步:点完就有一条话题,❌ 没有中间那张表(选成员/选可见性/确认)。
    expect(topicServiceMock.createTopic).toHaveBeenCalledWith(
      expect.objectContaining({ sourceChatId: 'chat-1', sourceMessageId: 'msg-1' }),
    )

    // 点话题 = 换主会话(#62):建好的话题经打开会话的那一条路换上来,❌ 不开分栏。
    expect(opened.chatIds).toEqual(['topic-1'])
    expect(harness.container.querySelector('[data-testid="topic-split-pane"]')).toBeNull()
    // 老的群 thread 面板不该再出现(同名不同物,两个并存就是产品里有两个「话题」)。
    expect(harness.container.querySelector('[data-testid="group-thread-panel"]')).toBeNull()
  })

  // 链接、通知、App 点名、⌘K 面板都只是把这条对话摆上来:话题和群一样是一条主会话,摆上来就是它自己(#62)。
  it.each([['in a block', false], ['on the phone chat page', true]])('%s, a topic put up as the chat stays the main conversation', async (_where, mobile) => {
    const setActiveChatId = vi.fn()
    await renderChatArea({
      activeChat: chat({ id: 'topic-1', kind: 'topic', name: '登录页白屏', source_chat_id: 'chat-1' }),
      activeChatId: 'topic-1',
      setActiveChatId,
      messages: [],
      mobile,
    })
    expect(setActiveChatId).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-chat-surface="topic-1"]')).not.toBeNull()
  })
})
