// @vitest-environment jsdom
//
// @@@6418 群成员面板成为「和人有关的操作」的唯一入口。判据钉的是会被悄悄做坏的几处:
//   ① 搜索按行上看得见的字匹配(名字 / 主人 / 引擎),而且真的会滤掉不匹配的行 —— 带反例。
//   ② 入群申请在面板里原地打开,返回回到**成员列表**(owner 在 mock 里点出来的 bug:
//      原来跳进设置抽屉的「群管理 → 入群申请」,一按返回就落到了群管理)。
//   ③ 普通成员:没有申请入口;点一行打开的资料卡没有角色 / 移出控件。带正例:群主看得到。
//   ④ 群主的 ⋯ 快捷菜单真的调到移出成员,并重读名册。
//   ⑤ Agent owners and source-group managers may edit listen mode; role/removal protection stays separate.
import { act, Fragment, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAgentEngineOverride, setAgentModelNameOverride, clearAgentModelNameOverrides } from '../../support/agentModelNameTestDouble'
// Destructive actions ask first (lib/confirmDanger); here the person confirms.
const confirmDangerMock = vi.hoisted(() => vi.fn(async (_args: unknown) => true))
vi.mock('../../../apps/desktop/src/lib/confirmDanger', async (original) => ({ ...(await original<object>()), confirmDanger: confirmDangerMock, confirmConversationAction: vi.fn(async () => true) }))
// The panel runs here without the task page's app state (no sessions on this machine): an agent's own group is not known.
vi.mock('../../../apps/desktop/src/session/renderer/features/sidebar/inner-sidebar-scope', async (original) => ({ ...(await original<object>()), agentHomeGroup: () => null }))
import type { GroupChatSettings, GroupAgentItem, GroupCollabSnapshot, GroupMemberItem } from '../../../packages/core/src/shared/types/chat'
import type { DisplayIdentity } from '../../../apps/desktop/src/lib/displayIdentity'
import { installIdentityDirectoryBridge, publishProfileDirectory } from '../../../apps/desktop/src/lib/account/identityDirectoryBridge'
import { chat, createNode, createReactHarness, device, displayIdentity, renderWithAppProviders, typeInto, waitForCondition } from '../../support/testHarness'
import { notifyManager } from '@tanstack/react-query'
import type { ActiveMemberProfile } from '../../../apps/desktop/src/components/memberProfileModels'
import type { MemberProfileCardModel } from '../../../apps/desktop/src/components/MemberProfileCard'
import { closeInfoTab, infoTabOf, openInfoTab } from '../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-layouts'
import { publishAgentSessions } from '../../../apps/desktop/src/session/renderer/features/sessions/stores/agent-sessions-bridge'
import type { MemberProfileChatTarget } from '../../../apps/desktop/src/components/MemberProfileCard'
import { DevicesContext } from '../../../apps/desktop/src/store/devicesContext'
import { removeDeviceSessions, updateDeviceSessions } from '../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { publishRendererSession } from '../../../apps/desktop/src/lib/sessionPublication'
import { readViewState } from '../../../apps/desktop/src/lib/viewStateTable'
import { viewStateCache } from '../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache'
import type { Roster } from '../../../apps/desktop/src/lib/sync/listAnswers'
import { bindTestRosters, readRoom, rosterOf } from '../../support/rosterCells'

const shell = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => shell.mobile, readMobileShell: () => shell.mobile }))

vi.mock('../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getGroupChatSettings: vi.fn(),
    updateGroupChatSettings: vi.fn(),
    listManagedGroupJoinRequests: vi.fn(),
    decideGroupJoin: vi.fn(async () => {}),
    setAgentListenMode: vi.fn(async () => {}),
    setGroupMemberRole: vi.fn(async () => {}),
    removeGroupMember: vi.fn(async () => {}),
  },
}))
const transferGroupOwnerMock = vi.hoisted(() => vi.fn(async (_chatId: string, _userId: string) => {}))
vi.mock('../../../apps/desktop/src/lib/groupAdmin', () => ({ transferGroupOwner: transferGroupOwnerMock }))
vi.mock('../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../support/agentDisplayStatusTestDouble'))
vi.mock('../../../apps/desktop/src/hooks/useAgentModelName', () => import('../../support/agentModelNameTestDouble'))
vi.mock('../../../apps/desktop/src/lib/identityReadAdapter', () => ({
  readRequiredDisplayIdentities: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, type: 'human', display_name: `申请人-${id}` }))),
}))

const { chatService } = await import('../../../apps/desktop/src/lib/chat')
const { MemberListPanelFixture: MemberListPanel } = await import('../../support/MemberListPanelFixture')
const { MemberListPanel: ControlledMemberListPanel } = await import('../../../apps/desktop/src/components/chat/MemberListPanel')

const listJoinRequests = vi.mocked(chatService.listManagedGroupJoinRequests)
const removeMember = vi.mocked(chatService.removeGroupMember)
const setListenMode = vi.mocked(chatService.setAgentListenMode)
const { groupSettings } = await import('../../../apps/desktop/src/components/chat/useGroupChatSettings')
const getSettings = vi.mocked(chatService.getGroupChatSettings)
function authority(canManage = true): GroupChatSettings {
  return { id: 'chat-1', name: 'Topic', my_role: canManage ? 'owner' : 'member', can_manage: canManage, can_dissolve: canManage, can_archive_topic: canManage, allow_member_invite: false } as GroupChatSettings
}

function agentItem(id: string, overrides: Partial<GroupAgentItem> = {}): GroupAgentItem {
  return {
    id, role: 'member', type: 'agent', account_status: 'active', listen_mode: 'passive', ...overrides,
  }
}
function humanItem(id: string, role: GroupMemberItem['role'] = 'member'): GroupMemberItem {
  return { id, role, type: 'human', account_status: null }
}
function collab(agents: GroupAgentItem[], humans: GroupMemberItem[]): GroupCollabSnapshot {
  return {
    humans, agents,
  }
}
const SNAPSHOT = collab(
  [agentItem('codex'), agentItem('claude')],
  [humanItem('owner-1', 'owner'), humanItem('member-1'), humanItem('member-2')],
)
const IDENTITIES: DisplayIdentity[] = [
  displayIdentity('owner-1', { display_name: '群主甲' }),
  displayIdentity('member-1', { display_name: '成员乙' }),
  displayIdentity('member-2', { display_name: '成员丙' }),
  displayIdentity('codex', { type: 'agent', display_name: '写代码的', owner_user_id: 'member-1' }),
  displayIdentity('claude', { type: 'agent', display_name: '写文档的', owner_user_id: 'owner-1' }),
]

let harness: ReturnType<typeof createReactHarness>
let viewAccount = 0
beforeEach(() => {
  setAgentModelNameOverride('codex', 'gpt-5.4')
  setAgentEngineOverride('codex', 'codex')
  setAgentEngineOverride('claude', 'claude-code')
  viewStateCache.forget('view:'); viewStateCache.forget('workspace:'); viewStateCache.forgetMemory('workspace:')
  harness = createReactHarness()
  // The view-state table is keyed by the signed-in account: a fresh one per case keeps one case's search words out of the next.
  publishRendererSession('SIGNED_IN', { user: { id: `view-${viewAccount++}` } } as never)
  getSettings.mockResolvedValue(authority())
  readRoom.mockResolvedValue({ snapshot: SNAPSHOT, identities: IDENTITIES })
  listJoinRequests.mockResolvedValue([])
  // The viewer's own agent, as the server answers it on that agent's full row.
  installIdentityDirectoryBridge()
  publishProfileDirectory({ claude: displayIdentity('claude', { type: 'agent', openable: true }) })
})
afterEach(() => {
  publishProfileDirectory(null)
  clearAgentModelNameOverrides()
  harness.cleanup()
  vi.clearAllMocks()
  shell.mobile = false
  closeInfoTab('group-navigation')
  closeInfoTab('other-group-navigation')
  publishAgentSessions(new Map())
  removeDeviceSessions('navigation-device')
})

const head = (title: ReactNode, actions: ReactNode) => createNode(Fragment, null, title, actions)

describe('member drawer uses the conversation snapshot', () => {
  const identitiesById = Object.fromEntries(IDENTITIES.map((identity) => [identity.id, identity]))
  it('uses the host settings without issuing another settings request', async () => {
    getSettings.mockClear()
    await renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'chat-1', chatKind: 'group', head, snapshot: SNAPSHOT, onReload: vi.fn(async () => {}),
      settingsState: { settings: authority(true), error: null, setError: vi.fn(), update: vi.fn(async () => true), setAvatarUrl: vi.fn(), reload: vi.fn() },
    }), { auth: { id: 'owner-1' }, chat: { identitiesById }, contacts: { contacts: [] } })
    expect(getSettings).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-member-row="codex"]')).not.toBeNull()
  })
  it('not read yet and nothing held: the rows\' places, no section and no 0; read, the rows', async () => {
    const render = (snapshot: typeof SNAPSHOT | null) => renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'chat-1', chatKind: 'group', head, snapshot, onReload: vi.fn(() => new Promise<void>(() => {})),
    }), { auth: { id: 'owner-1' }, chat: { identitiesById }, contacts: { contacts: [] } })
    await render(null)
    expect(harness.container.querySelector('[data-testid="member-list-pending"] [data-unknown]')).not.toBeNull()
    expect(harness.container.querySelector('[data-member-section]')).toBeNull()
    await render(SNAPSHOT)
    expect(harness.container.querySelector('[data-testid="member-list-pending"]')).toBeNull()
    expect(harness.container.querySelector('[data-member-row="codex"]')).not.toBeNull()
  })
  it('renders known names, roles and agent metadata while the refresh is pending, including on reopen', async () => {
    const refresh = vi.fn(() => new Promise<void>(() => {}))
    const render = () => renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'chat-1', chatKind: 'group', head, snapshot: SNAPSHOT, onReload: refresh,
    }), { auth: { id: 'owner-1' }, chat: { identitiesById }, contacts: { contacts: [] } })
    await render()
    expect(harness.container.querySelector('[data-member-row="owner-1"]')?.textContent).toContain('群主甲')
    expect(harness.container.querySelector('[data-member-row="codex"]')?.textContent).toContain('gpt-5.4')
    await harness.render(null)
    await render()
    expect(harness.container.querySelector('[data-member-row="codex"]')?.textContent).toContain('gpt-5.4')
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(readRoom).not.toHaveBeenCalled()
  })
})
let revisionListeners: Array<{ event: unknown; listener: (operations: { revision: string; event: string; payload: unknown }[]) => void }> = []
async function renderPanel(viewerId = 'owner-1', chatId = 'chat-1') {
  getSettings.mockResolvedValue(authority(viewerId === 'owner-1'))
  revisionListeners = []
  await renderWithAppProviders(
    harness,
    createNode(MemberListPanel, { chatId, chatKind: 'group', head }),
    { auth: { id: viewerId }, chat: {
      identitiesById: {}, getImRepository: async () => ({ putIdentities: vi.fn(async () => {}) }) as never,
      subscribeAccountRevision: ((event: unknown, listener: never) => {
        const entry = { event, listener }
        revisionListeners.push(entry)
        return () => { revisionListeners = revisionListeners.filter((other) => other !== entry) }
      }) as never,
    }, contacts: { contacts: [] } },
  )
  await waitForCondition(() => rowIds().length > 0, 'member rows rendered')
  // gugu-dev#181 我自己的 agent 收在「我的 agent · N」里;这一组用例判的是每一行的行为,先摊开。
  const mine = q('[data-member-group="mine"]')
  if (mine?.getAttribute('aria-expanded') === 'false') await click(mine)
}
const rowIds = () => [...harness.container.querySelectorAll('[data-member-row]')].map((row) => row.getAttribute('data-member-row'))
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null
async function click(element: HTMLElement | null) {
  expect(element).not.toBeNull()
  await act(async () => { element!.click(); await Promise.resolve(); await Promise.resolve() })
}

describe('#969 leaving the group info page', () => {
  async function renderMembers(onOpenUserChat = vi.fn()) {
    publishAgentSessions(new Map([['claude', { projectId: 'project-1', sessionId: 'session-1' }]]))
    updateDeviceSessions('navigation-device', { sessions: [{
      conversationId: 'session-1', projectId: 'project-1', title: 'Task', harness: 'claude', runtime: 'acp',
      agentStatus: null, lastInteractedAt: null, supported: true, agent: { userId: 'claude' },
    }], cached: false, loading: false, error: null })
    openInfoTab('group-navigation', 'members')
    openInfoTab('other-group-navigation', 'members')
    const members = createNode(ControlledMemberListPanel, {
      chatId: 'group-navigation', chatKind: 'group', head, snapshot: SNAPSHOT,
      onReload: vi.fn(async () => {}), onOpenUserChat,
    })
    await renderWithAppProviders(harness, createNode(DevicesContext.Provider, { value: {
      devices: [device('navigation-device', [])], loading: false, error: null,
      refresh: vi.fn(async () => {}), rename: vi.fn(async () => {}), remove: vi.fn(async () => {}),
      listBoundAgents: vi.fn(async () => []),
    } }, members), { auth: { id: 'owner-1' }, chat: {
      identitiesById: Object.fromEntries(IDENTITIES.map((identity) => [identity.id, identity])),
    }, contacts: { contacts: [] } })
  }

  it.each([
    [true, 'claude', 'agent'], [true, 'member-1', 'human'],
    [false, 'claude', 'agent'], [false, 'member-1', 'human'],
  ] as const)('Message on mobile=%s to %s closes only the mobile source info before routing', async (mobile, memberId, type) => {
    shell.mobile = mobile
    const sourceAtNavigation: Array<ReturnType<typeof infoTabOf>> = []
    const open = vi.fn((_target: MemberProfileChatTarget) => { sourceAtNavigation.push(infoTabOf('group-navigation')) })
    await renderMembers(open)
    await click(q(`[data-member-row="${memberId}"]`))
    await click(q(type === 'agent' ? '[data-testid="agent-card-open-session"]' : '[data-testid="member-profile-send-message-button"]'))
    expect(open).toHaveBeenCalledOnce()
    expect(open.mock.calls[0]?.[0]).toMatchObject({ id: memberId, type })
    if (type === 'agent') expect(open.mock.calls[0]?.[0].session).toEqual({ projectId: 'project-1', sessionId: 'session-1' })
    expect(sourceAtNavigation).toHaveLength(1)
    if (mobile) expect(sourceAtNavigation[0]).toBeNull()
    else expect(sourceAtNavigation[0]).not.toBeNull()
    expect(infoTabOf('other-group-navigation')).not.toBeNull()
  })

  it('the phone members page has no New Agent of its own: the group composer New task is the one entry', async () => {
    shell.mobile = true
    await renderMembers()
    expect(document.querySelector('[data-testid="member-list-create-agent"]')).toBeNull()
  })
})

describe('gugu-dev#181 我的智能体收成一组', () => {
  it('「我的智能体」与「其他人的智能体」是两组同级的分区(计数在分区标签右端):我的默认展开,收起后别人的智能体仍在自己那一组里', async () => {
    revisionListeners = []
    await renderWithAppProviders(
      harness,
      createNode(MemberListPanel, { chatId: 'chat-1', chatKind: 'group', head }),
      { auth: { id: 'owner-1' }, chat: {
        identitiesById: {}, getImRepository: async () => ({ putIdentities: vi.fn(async () => {}) }) as never,
        subscribeAccountRevision: (() => () => undefined) as never,
      }, contacts: { contacts: [] } },
    )
    await waitForCondition(() => rowIds().length > 0, 'member rows rendered')
    const toggle = q('[data-member-group="mine"] [aria-expanded]')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(toggle?.textContent).toContain('1')
    expect(rowIds()).toContain('claude')
    const others = q('[data-member-group="others"]')
    expect(others?.querySelector('[data-slot="section-label"]')?.textContent).toBe('其他人的智能体1')
    expect(others?.querySelector('[data-member-row="codex"]')).not.toBeNull()
    await click(toggle)
    expect(rowIds()).not.toContain('claude')
    expect(q('[data-member-group="others"] [data-member-row="codex"]')).not.toBeNull()
  })

  it('普通成员不标角色,自己的 agent 不写主人;档位是一行淡字', async () => {
    await renderPanel()
    expect(q('[data-member-role="member-1"]')).toBeNull()
    expect(q('[data-member-role="owner-1"]')?.textContent).toBeTruthy()
    expect(q('[data-member-row="claude"] [data-agent-meta="owner"]')).toBeNull()
    expect(q('[data-member-row="codex"] [data-agent-meta="owner"]')).not.toBeNull()
    expect(q('[data-member-row="codex"] [data-listen-mode-toggle]')?.textContent).toMatch(/^(主动|被动)$/)
  })
})

describe('#6418 群成员面板 —— 搜索', () => {
  it('fe-continuity A5: each chat keeps its search words across a remount, a new key and switching chats', async () => {
    await renderPanel()
    const search = () => q('[data-testid="member-list-search"] input, input[data-testid="member-list-search"]') as HTMLInputElement
    await typeInto(search(), '成员乙')
    expect(rowIds()).toEqual(['member-1', 'codex'])
    harness.cleanup(); harness = createReactHarness()
    await renderPanel()
    expect(search().value, 'remounted (closing the panel, the info tab key): the words are still there').toBe('成员乙')
    expect(rowIds()).toEqual(['member-1', 'codex'])
    harness.cleanup(); harness = createReactHarness()
    await renderPanel('owner-1', 'chat-2')
    expect(search().value, 'another chat has its own words').toBe('')
    harness.cleanup(); harness = createReactHarness()
    await renderPanel()
    expect(search().value).toBe('成员乙')
    await typeInto(search(), '')
    expect(readViewState({ conversation: 'chat-1', panel: 'members' }), 'back to how it started: no entry is kept').toEqual({})
  })

  it('按名字、主人、引擎匹配,并真的滤掉不匹配的行', async () => {
    await renderPanel()
    expect(rowIds()).toEqual(['owner-1', 'member-1', 'member-2', 'claude', 'codex'])
    const input = q('[data-testid="member-list-search"] input, input[data-testid="member-list-search"]') as HTMLInputElement
    expect(input).not.toBeNull()

    await typeInto(input, '成员乙')
    expect(rowIds()).toEqual(['member-1', 'codex']) // codex 的主人是成员乙
    await typeInto(input, 'codex')
    expect(rowIds()).toEqual(['codex'])
    await typeInto(input, '没有这个人')
    expect(rowIds()).toEqual([])
    expect(q('[data-testid="member-list-no-match"]')?.textContent).toContain('没有这个人')
    await typeInto(input, '')
    expect(rowIds()).toHaveLength(5)
  })
})

describe('#6418 群成员面板 —— 入群申请不在这里', () => {
  it('群主打开面板:不读入群申请、也没有申请入口(申请归通讯录「新的请求」)', async () => {
    listJoinRequests.mockResolvedValue([
      { id: 'req-1', chat_id: 'chat-1', requester_user_id: 'applicant-1', requester_type: 'human', requested_by_user_id: null, message: '想加入', status: 'pending', created_at: '2026-09-24T00:00:00.000Z' },
    ] as never)
    await renderPanel('owner-1')
    expect(listJoinRequests).not.toHaveBeenCalled()
    expect(q('[data-testid="member-list-join-requests"]')).toBeNull()
    expect(document.body.textContent).not.toContain('入群申请')
  })
})

describe('#6418 群成员面板 —— 资料卡与管理', () => {
  it('普通成员点一行:资料卡打开,但没有角色 / 移出控件', async () => {
    await renderPanel('member-2')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => q('[data-testid="group-member-profile-menu"]') !== null, 'profile card open')
    expect(q('[data-testid="group-member-profile-menu"] select')).toBeNull()
    expect(q('[data-testid="group-member-profile-menu"]')?.textContent).not.toContain('移出群聊')
  })

  it('反例:群主点同一行,资料卡里有角色选择与移出', async () => {
    await renderPanel('owner-1')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => q('[data-testid="group-member-profile-menu"]') !== null, 'profile card open')
    expect(q('[data-testid="group-member-profile-menu"] select')).not.toBeNull()
    expect(q('[data-testid="group-member-profile-menu"]')?.textContent).toContain('移出群聊')
  })

  it('群主不能在角色下拉里选「群主」:转让是单独的动作,先确认、说清自己变成管理员,再转并重读名册', async () => {
    await renderPanel('owner-1')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => q('[data-profile-transfer-owner="member-1"]') !== null, 'transfer action shown')
    expect([...document.querySelectorAll('[data-profile-role-select="member-1"] option')].map((option) => (option as HTMLOptionElement).value)).toEqual(['admin', 'member'])
    const readsBefore = readRoom.mock.calls.length
    await click(q('[data-profile-transfer-owner="member-1"]'))
    await waitForCondition(() => transferGroupOwnerMock.mock.calls.length === 1, 'transfer called')
    expect(confirmDangerMock).toHaveBeenCalledWith(expect.objectContaining({ title: '转让群主', description: expect.stringContaining('你将成为管理员') }))
    expect(String((confirmDangerMock.mock.calls[0]![0] as { description: string }).description)).toContain('成员乙')
    expect(transferGroupOwnerMock).toHaveBeenCalledWith('chat-1', 'member-1')
    await waitForCondition(() => readRoom.mock.calls.length > readsBefore, 'roster reloaded')
    // The card (a popover above dialogs) closed before asking, so the confirmation is not drawn under it.
    await waitForCondition(() => q('[data-testid="group-member-profile-menu"]') === null, 'profile card closed')
  })

  it('没确认就不转;agent 和非群主都没有这个动作', async () => {
    confirmDangerMock.mockResolvedValueOnce(false)
    await renderPanel('owner-1')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => q('[data-profile-transfer-owner="member-1"]') !== null, 'transfer action shown')
    await click(q('[data-profile-transfer-owner="member-1"]'))
    await waitForCondition(() => confirmDangerMock.mock.calls.length === 1, 'asked')
    expect(transferGroupOwnerMock).not.toHaveBeenCalled()
    await click(q('[data-member-row="codex"]'))
    await waitForCondition(() => q('[data-profile-role-select="codex"]') !== null, 'agent card open')
    expect(q('[data-profile-transfer-owner]')).toBeNull()
  })

  it('a non-owner manager has role controls but no transfer action', async () => {
    getSettings.mockResolvedValue({ ...authority(), my_role: 'admin' })
    await renderWithAppProviders(harness, createNode(MemberListPanel, { chatId: 'chat-1', chatKind: 'group', head }),
      { auth: { id: 'member-2' }, chat: { identitiesById: {}, getImRepository: async () => ({ putIdentities: vi.fn(async () => {}) }) as never,
        subscribeAccountRevision: (() => () => {}) as never }, contacts: { contacts: [] } })
    await waitForCondition(() => q('[data-member-row="member-1"]') !== null, 'rows')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => q('[data-profile-role-select="member-1"]') !== null, 'role select shown')
    expect(q('[data-profile-transfer-owner]')).toBeNull()
  })

  it('群主行尾 ⋯ → 移出群聊:调到 removeGroupMember 并重读名册;群主自己那行没有 ⋯', async () => {
    await renderPanel('owner-1')
    expect(q('[data-member-row="owner-1"] button[aria-label^="管理"]')).toBeNull()
    await click(q('[data-member-row="codex"] button[aria-label^="管理"]'))
    await waitForCondition(() => [...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent === '移出群聊'), 'menu open')
    const removeItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === '移出群聊') as HTMLElement
    const readsBefore = readRoom.mock.calls.length
    await click(removeItem)
    await waitForCondition(() => removeMember.mock.calls.length === 1, 'remove called')
    expect(removeMember).toHaveBeenCalledWith('chat-1', 'codex')
    await waitForCondition(() => readRoom.mock.calls.length > readsBefore, 'roster reloaded')
  })

  it('普通成员看不到任何 ⋯ 管理钮', async () => {
    await renderPanel('member-2')
    expect(q('[data-testid="member-list-panel"] button[aria-label^="管理"]')).toBeNull()
  })
})

describe('Agent owner and source-group listen-mode controls', () => {
  // 点击都包在 act 里冲刷过(见 click):mutation 在 onClick 里同步发出、菜单与资料卡随那次渲染出来,直接断言,不等墙钟。
  const toggle = (agentId: string) => q(`[data-member-row="${agentId}"] [data-listen-mode-toggle]`) as HTMLElement | null
  const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)
  const card = () => q('[data-testid="group-member-profile-menu"]')
  const segment = (label: string) => [...(card()?.querySelectorAll('.gg-pop-lmseg-btn') ?? [])].find((b) => b.textContent === label) as HTMLElement | undefined

  it('普通成员改得动自己的 agent,改不动别人的', async () => {
    await renderPanel('member-1')
    await click(toggle('claude'))
    expect(setListenMode).not.toHaveBeenCalled()
    await click(toggle('codex'))
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'codex', 'active']])
  })

  it('lets a group owner change both another member’s agent and their own', async () => {
    await renderPanel('owner-1')
    await click(toggle('codex'))
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'codex', 'active']])
    await click(toggle('claude'))
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'codex', 'active'], ['chat-1', 'claude', 'active']])
  })

  it('lets a group owner edit another member’s agent from the profile while preserving other controls', async () => {
    await renderPanel('owner-1')
    await click(q('[data-member-row="codex"]'))
    expect(card()).not.toBeNull()
    await click(segment('主动') ?? null)
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'codex', 'active']])
    expect(q('[data-testid="group-member-profile-menu"] select')).not.toBeNull()
    expect(q('[data-profile-remove-button="codex"]')?.textContent).toBe('移出群聊')
    expect(q('[data-profile-remove-hint="codex"]')).toBeNull()
    // 阳控:同一张卡、同一个分段,换成群主自己的 agent 就真的改了。
    await click(q('[data-member-row="claude"]'))
    await click(segment('主动') ?? null)
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'codex', 'active'], ['chat-1', 'claude', 'active']])
  })

  it('includes listen-mode editing in a group owner’s menu for another agent', async () => {
    await renderPanel('owner-1')
    await click(q('[data-member-row="codex"] button[aria-label^="管理"]'))
    // menu-table.ts @@@menu-order: listen mode (weekly) before admin (once, if ever); removing is last.
    expect(menuItems()).toEqual(['改为主动', '设为管理员', '移出群聊'])
  })

  it('普通成员只在自己的智能体上有 ⋯:改档位、移出本群', async () => {
    await renderPanel('member-1')
    expect(q('[data-member-row="claude"] button[aria-label^="管理"]')).toBeNull()
    expect(q('[data-member-row="member-2"] button[aria-label^="管理"]')).toBeNull()
    await click(q('[data-member-row="codex"] button[aria-label^="管理"]'))
    expect(menuItems()).toEqual(['改为主动', '移出本群'])
    await click([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === '移出本群') as HTMLElement)
    // Taking my own agent out asks the one own-agent question (removeOwnAgentPrompt), the same as its row in the group's column.
    expect(confirmDangerMock).toHaveBeenLastCalledWith(expect.objectContaining({ confirmLabel: '移出' }))
    expect(removeMember.mock.calls).toEqual([['chat-1', 'codex']])
  })

  it('普通成员点开自己智能体的资料卡:没有角色选择,有「移出本群」', async () => {
    await renderPanel('member-1')
    await click(q('[data-member-row="codex"]'))
    expect(card()).not.toBeNull()
    expect(q('[data-testid="group-member-profile-menu"] select')).toBeNull()
    expect(q('[data-profile-remove-button="codex"]')?.textContent).toBe('移出本群')
  })

  it('没改成:行上写出原因,不是「点了没反应」;下一次点击先清掉', async () => {
    setListenMode.mockRejectedValueOnce(new Error('permission denied (内部原因,不上屏)'))
    await renderPanel('member-1')
    await click(toggle('codex'))
    // 拒绝在 onClick 那次 act 之后的微任务里落地:再冲刷一轮。
    await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })
    // 一句对任何失败(断网、会话过期、被拦下)都成立的话;内部原因不上屏。
    expect(q('[data-listen-mode-error="codex"]')?.textContent).toBe('无法更改收听模式，设置未变更')
    expect(q('[data-listen-mode-error="claude"]')).toBeNull()
    await click(toggle('codex'))
    await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })
    expect(q('[data-listen-mode-error="codex"]')).toBeNull()
  })

  it('失败记在「这个群里的这个 agent」上:换到别的群,同一个 agent 不显示;换回来还在', async () => {
    setListenMode.mockRejectedValueOnce(new Error('offline'))
    await renderPanel('member-1', 'chat-1')
    await click(toggle('codex'))
    await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() })
    expect(q('[data-listen-mode-error="codex"]')).not.toBeNull()
    // 同一个面板实例换群重渲(右栏 / 消息区头像卡那份 hook 跨群不重挂)。
    await renderPanel('member-1', 'chat-2')
    expect(q('[data-listen-mode-error="codex"]')).toBeNull()
    // 阳控:换回来还在 —— 证明上面是按群过滤掉的,不是面板重挂把状态清了。
    await renderPanel('member-1', 'chat-1')
    expect(q('[data-listen-mode-error="codex"]')).not.toBeNull()
  })
})


describe('topic participant controls project server authority', () => {
  const updateAgentProfile = vi.fn(async () => {})
  async function renderTopic(viewerId: string, manageable: boolean, snapshot = SNAPSHOT) {
    getSettings.mockResolvedValue({ ...authority(manageable), can_dissolve: false })
    const reload = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'topic-1', chatKind: 'topic', chatName: 'Topic', head, snapshot, onReload: reload,
    }), { auth: { id: viewerId }, chat: { identitiesById: Object.fromEntries(IDENTITIES.map((identity) => [identity.id, identity])) }, contacts: { contacts: [], updateAgentProfile } })
    return reload
  }
  it.each([false, true])('a non-admin owner can change their topic Agent listen mode and remove it on mobile=%s', async (mobile) => {
    shell.mobile = mobile
    const reload = await renderTopic('member-1', false)
    await click(q('[data-member-row="codex"] [data-listen-mode-toggle]'))
    expect(setListenMode).toHaveBeenCalledWith('topic-1', 'codex', 'active')
    await click(q('[data-member-row="codex"]'))
    await waitForCondition(() => q('[data-profile-remove-button="codex"]') !== null, 'owned topic Agent profile')
    expect(q('[data-profile-remove-button="codex"]')?.textContent).toBe('移除 写代码的')
    expect(q('[data-profile-role-select="codex"]')).toBeNull()
    await click(q('[data-profile-remove-button="codex"]'))
    expect(removeMember).toHaveBeenCalledWith('topic-1', 'codex')
    expect(reload).toHaveBeenCalled()
  })
  it('reuses the canonical owned-Agent name editor inside a topic profile', async () => {
    await renderTopic('member-1', false)
    await click(q('[data-member-row="codex"]'))
    const nameEdit = document.querySelector<HTMLButtonElement>('[data-testid="group-member-profile-menu"] button[aria-label="重命名"]')
    expect(nameEdit).toBeTruthy()
    await click(nameEdit)
    const input = document.querySelector<HTMLInputElement>('[data-testid="group-member-profile-menu"] input')
    expect(input).not.toBeNull()
    await typeInto(input!, 'New canonical name')
    await act(async () => { input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(updateAgentProfile).toHaveBeenCalledWith('codex', { name: 'New canonical name' })
  })
  it('lets a source-group manager change a topic agent’s mode without a topic seat', async () => {
    await renderTopic('owner-1', true, { ...SNAPSHOT, humans: SNAPSHOT.humans.filter((human) => human.id !== 'owner-1') })
    expect(q('[data-testid="topic-name-edit"] [data-testid="group-name-edit"]')).not.toBeNull()
    expect(q('[data-group-add-menu]')).toBeNull()
    await click(q('[data-member-row="codex"]'))
    expect(q('[data-profile-remove-button="codex"]')).not.toBeNull()
    expect(q('[data-profile-role-select="codex"]')).toBeNull()
    const active = [...document.querySelectorAll<HTMLElement>('.gg-pop-lmseg-btn')].find((element) => element.textContent === '主动')
    await click(active!)
    expect(setListenMode).toHaveBeenCalledWith('topic-1', 'codex', 'active')
  })
  it('protects the main-group owner’s group seat without treating their topic participation as ownership', async () => {
    await renderTopic('member-2', true)
    await click(q('[data-member-row="owner-1"]'))
    expect(q('[data-profile-remove-button="owner-1"]')).not.toBeNull()
    expect(q('[data-profile-role-select="owner-1"]')).toBeNull()
  })
  it('a legacy topic owner gets no management controls when the server denies source authority', async () => {
    await renderTopic('owner-1', false)
    expect(q('[data-testid="topic-name-edit"] [data-testid="group-name-edit"]')).toBeNull()
    await click(q('[data-member-row="member-1"]'))
    expect(q('[data-profile-remove-button="member-1"]')).toBeNull()
    expect(q('[data-profile-role-select="member-1"]')).toBeNull()
  })
  it('a topic participant can leave through their own profile regardless of management role', async () => {
    await renderTopic('member-2', false)
    await click(q('[data-member-row="member-2"]'))
    const leave = q('[data-profile-remove-button="member-2"]')
    expect(leave?.textContent).toBe('退出话题')
    expect(q('[data-profile-remove-hint="member-2"]')?.textContent).toBe('你仍可阅读，只是不再收到这个话题的通知')
    await click(leave)
    expect(removeMember).toHaveBeenCalledWith('topic-1', 'member-2')
  })
  it.each(['profile', 'menu'])('topic removal uses a neutral label and the topic scope through %s', async (surface) => {
    await renderTopic('owner-1', true)
    const hint = '对方仍可阅读，只是不再收到这个话题的通知'
    let remove: HTMLElement | null
    if (surface === 'profile') {
      await click(q('[data-member-row="member-2"]'))
      remove = q('[data-profile-remove-button="member-2"]')
      expect(remove?.textContent).toBe('移除 成员丙')
      expect(q('[data-profile-remove-hint="member-2"]')?.textContent).toBe(hint)
    } else {
      await click(q('[data-member-row="member-2"] button[aria-label^="管理"]'))
      remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.startsWith('移除 成员丙')) ?? null
      expect(remove?.textContent).toBe(`移除 成员丙${hint}`)
    }
    await click(remove)
    expect(removeMember).toHaveBeenCalledWith('topic-1', 'member-2')
  })
})


describe('group administrator agent listen mode', () => {
  it.each(['row', 'profile', 'menu'] as const)('lets an administrator change the group owner’s agent through %s', async (surface) => {
    getSettings.mockResolvedValue({ ...authority(true), my_role: 'admin', can_dissolve: false })
    await renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'chat-1', chatKind: 'group', head, snapshot: SNAPSHOT, onReload: vi.fn(async () => {}),
    }), { auth: { id: 'member-2' }, chat: { identitiesById: Object.fromEntries(IDENTITIES.map((identity) => [identity.id, identity])) }, contacts: { contacts: [] } })
    if (surface === 'row') {
      await click(q('[data-member-row="claude"] [data-listen-mode-toggle]'))
    } else if (surface === 'profile') {
      await click(q('[data-member-row="claude"]'))
      const active = [...document.querySelectorAll<HTMLElement>('.gg-pop-lmseg-btn')].find((element) => element.textContent === '主动')
      expect(active).toBeDefined()
      await click(active!)
    } else {
      await click(q('[data-member-row="claude"] button[aria-label^="管理"]'))
      const active = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === '改为主动')
      expect(active).toBeDefined()
      await click(active!)
    }
    expect(setListenMode.mock.calls).toEqual([['chat-1', 'claude', 'active']])
  })
})

describe('source-group listen-mode authority boundaries', () => {
  it.each([
    { name: 'a revoked administrator', my_role: 'admin', can_manage: false, kind: 'group' },
    { name: 'a private-topic creator', my_role: 'member', can_manage: true, kind: 'topic' },
  ] as const)('does not borrow listen-mode authority for $name', async ({ my_role, can_manage, kind }) => {
    getSettings.mockResolvedValue({ ...authority(), my_role, can_manage })
    await renderWithAppProviders(harness, createNode(ControlledMemberListPanel, {
      chatId: 'chat-1', chatKind: kind, head, snapshot: SNAPSHOT, onReload: vi.fn(async () => {}),
    }), { auth: { id: 'member-2' }, chat: { identitiesById: Object.fromEntries(IDENTITIES.map((identity) => [identity.id, identity])) }, contacts: { contacts: [] } })
    // Without authority the listen toggle is inert: its press is the row's, which opens the card (the row is its Trigger;
    // pressing the row again would close it).
    await click(q('[data-member-row="claude"] [data-listen-mode-toggle]'))
    expect(setListenMode).not.toHaveBeenCalled()
    const active = [...document.querySelectorAll<HTMLElement>('.gg-pop-lmseg-btn')].find((element) => element.textContent === '主动')
    expect(active).toBeDefined()
    await click(active!)
    expect(setListenMode).not.toHaveBeenCalled()
  })
})

const { useTopicScopedMemberProfile } = await import('../../../apps/desktop/src/hooks/useTopicScopedMemberProfile')
const { followRendererSession, queryClient } = await import('../../../apps/desktop/src/lib/replica')
const { openImRepository, provideImRepositoryOpener } = await import('../../../apps/desktop/src/lib/imRepository')
const { createMemoryLocalSyncDb } = await import('../../../apps/desktop/src/lib/localSyncDb')
const { ChatSettingsPanel } = await import('../../../apps/desktop/src/components/chat/ChatSettingsPanel')
// #62 a topic is a main conversation: a card opened in it shows the topic's listen mode and writes to the topic; its Details
// read the topic's own roster (not the source group's) and open them from the members block.
describe('a topic open as the main conversation', () => {
  // In the group's roster a1 is active: the number a card in the topic used to show.
  const groupMember: MemberProfileCardModel = {
    id: 'a1', guguNumber: null, displayName: 'Claude 28', avatar: null, bio: null, email: null, type: 'agent',
    role: 'member', profileScope: 'group', listenMode: 'active', ownerUserId: 'owner-1',
  }
  const opened: ActiveMemberProfile = { member: groupMember, preferredSide: 'right' }
  const groupEdit = { onChangeListenMode: vi.fn(async () => {}), busy: false }
  let result: ReturnType<typeof useTopicScopedMemberProfile>
  function Probe({ mainTopicChatId }: { mainTopicChatId: string | null }) {
    result = useTopicScopedMemberProfile({ profile: opened, mainTopicChatId, currentUserId: 'owner-1', groupEditControlsFor: () => groupEdit })
    return null
  }
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  let repository: Awaited<ReturnType<typeof openImRepository>>
  const rostersRead = vi.fn<(chatId: string) => Roster>()
  let unbindRosters = () => {}
  let withdrawOpener = () => {}
  beforeEach(async () => {
    notifyManager.setScheduler((callback) => { callback() })
    followRendererSession('SIGNED_IN', 'owner-1')
    repository = await openImRepository('owner-1', { adapter: createMemoryLocalSyncDb() })
    // The chat provider offers its opener to readers outside it (@@@one-opener).
    withdrawOpener = provideImRepositoryOpener('owner-1', { open: async () => repository, now: () => repository })
    getSettings.mockResolvedValue({ id: 'topic-1', my_role: 'member', can_manage: false } as GroupChatSettings)
    const topic = collab([agentItem('a1', { listen_mode: 'passive' })], [humanItem('owner-1', 'owner')])
    rostersRead.mockImplementation((chatId) => rosterOf(chatId, topic))
    unbindRosters = bindTestRosters('owner-1', rostersRead)
  })
  afterEach(() => { unbindRosters(); queryClient.clear(); withdrawOpener(); repository.close() })

  it('a card opened in a topic shows the topic\'s listen mode and writes it to the topic id', async () => {
    await harness.render(createNode(Probe, { mainTopicChatId: 'topic-1' }))
    await settle()
    expect(rostersRead).toHaveBeenCalledWith('topic-1')
    expect(result?.profile.member.listenMode).toBe('passive')
    expect(result?.editControls).not.toBe(groupEdit)
    await act(async () => { await result?.editControls?.onChangeListenMode?.('active') })
    expect(setListenMode).toHaveBeenCalledWith('topic-1', 'a1', 'active')
  })

  // Q1035 B8: with the roster unread the member is not confirmed, so the card offers no Whisper or listen mode (统筹 12-13).
  it('a topic member card when its roster read fails: no task or action rows, and no Whisper or listen mode', async () => {
    const { MemberProfileCard } = await import('../../../apps/desktop/src/components/MemberProfileCard')
    const { groupRoster } = await import('../../../apps/desktop/src/hooks/useRoomCollab')
    const { applyLocalePreference, getLocaleSnapshot } = await import('../../../apps/desktop/src/i18n/runtime')
    const locale = getLocaleSnapshot().preference
    function Card() {
      const shown = useTopicScopedMemberProfile({ profile: opened, mainTopicChatId: 'topic-1', currentUserId: 'owner-1', groupEditControlsFor: () => groupEdit })
      return shown && <MemberProfileCard member={shown.profile.member} editControls={shown.editControls} onWhisper={vi.fn()} onFindMessages={vi.fn()} />
    }
    const show = async () => {
      await renderWithAppProviders(harness, <Card />, { auth: { id: 'owner-1' }, contacts: { contacts: [] } })
      await settle()
      const card = harness.container.querySelector<HTMLElement>('.gg-pop')!
      expect(card.textContent).toContain('Claude 28')
      expect(card.textContent).not.toMatch(/Current task|Latest action/)
      return { text: card.textContent, buttons: [...card.querySelectorAll('button')].map(button => button.textContent) }
    }
    try {
      applyLocalePreference('en-US', false)
      const read = await show()
      expect(read.buttons).toContain('Whisper')
      await harness.render(null)
      const failed = new Error('topic roster unavailable')
      rostersRead.mockImplementation(() => { throw failed })
      const missing = await show()
      expect(groupRoster.peek('topic-1', 'topic')).toMatchObject({ error: failed })
      expect(read.buttons).toEqual(expect.arrayContaining(['Whisper', 'Passive', 'Proactive']))
      expect(missing.buttons).not.toContain('Whisper')
      expect(missing.buttons).not.toContain('Passive')
      expect(missing.buttons).not.toContain('Proactive')
      expect(missing.buttons.some(text => /Search/.test(text ?? ''))).toBe(true)
      expect(missing.text).toContain('Gugu ID')
    } finally { await harness.render(null); applyLocalePreference(locale, false) }
  })

  it('counter-example: a card opened in a group keeps the group\'s listen mode and edit controls', async () => {
    await harness.render(createNode(Probe, { mainTopicChatId: null }))
    await settle()
    expect(result?.profile.member.listenMode).toBe('active')
    expect(result?.editControls).toBe(groupEdit)
    expect(rostersRead).not.toHaveBeenCalled()
  })

  async function renderTopicSettings(mobile: boolean, viewer = 'owner-1') {
    shell.mobile = mobile
    await renderWithAppProviders(harness, createNode(ChatSettingsPanel, {
      activeChat: chat({ id: 'topic-1', kind: 'topic', name: 'Current topic', source_chat_id: 'source' }), mobile,
      messages: [], onClose: vi.fn(),
      onSetNotificationLevel: vi.fn(), onTogglePinned: vi.fn(), memberProfiles: [], currentUserId: viewer,
      groupCollabSnapshot: SNAPSHOT, groupAgentStatuses: {}, onReloadGroupCollab: vi.fn(),
      onLeaveGroup: vi.fn(), onDissolveGroup: vi.fn(),
    } as never), { auth: { id: viewer }, contacts: { contacts: [] }, chat: { chats: viewer === 'owner-1' ? [chat({ id: 'topic-1', kind: 'topic', name: 'Current topic', source_chat_id: 'source' })] : [], getImRepository: async () => repository } })
    await settle()
  }

  it.each([false, true])('renames the topic through the shared settings entry (mobile=%s)', async (mobile) => {
    const topic = { ...authority(), id: 'topic-1', name: 'Current topic' }
    getSettings.mockResolvedValue(topic)
    vi.mocked(chatService.updateGroupChatSettings).mockResolvedValueOnce({ ...topic, name: '新话题' })
    await renderTopicSettings(mobile)
    const edit = q('[data-testid="group-name-edit"]')
    expect(edit?.getAttribute('aria-label')).toBe('编辑话题名')
    await click(edit)
    const input = document.querySelector<HTMLInputElement>('input[placeholder="话题名称"]')!
    expect(input.value).toBe('Current topic')
    await typeInto(input, '新话题')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(vi.mocked(chatService.updateGroupChatSettings).mock.calls).toEqual([['topic-1', { name: '新话题' }]])
    expect(groupSettings.peekValue('topic-1')?.name).toBe('新话题')
    expect(q('[data-testid="group-name-display"]')?.textContent).toContain('新话题')
  })

  // A source-group member reads a topic without a seat in it: nothing of theirs to set there, nothing to leave.
  it.each([[false, 'owner-1', true], [false, 'member-2', false], [true, 'owner-1', true], [true, 'member-2', false]])(
    'offers notifications, pin and Leave only to someone in the topic (mobile=%s, viewer %s)', async (mobile, viewer, offered) => {
      await renderTopicSettings(mobile, viewer)
      expect(q('[data-testid="group-settings-members"]')).not.toBeNull()
      const rows = mobile ? ['.gg-room-notification', '.gg-room-pin'] : ['[data-testid="chat-details-notifications"]', '[data-testid="chat-drawer-pin-switch"]']
      for (const row of [...rows, '[data-testid="topic-details-leave"]']) expect(q(row) !== null, row).toBe(offered)
    })

  it.each([false, true])('its Details read the topic roster, not the source group (mobile=%s)', async (mobile) => {
    await renderTopicSettings(mobile)
    if (!mobile) {
      for (const key of ['search', 'folder', 'apps', 'back-to-group', 'topics']) {
        expect(q(`[data-testid="chat-details-${key}"]`)).toBeNull()
      }
    }
    expect(q('[data-testid="member-list-panel"]')).toBeNull()
    await click(q('[data-testid="group-settings-members"]'))
    await settle()
    expect(rostersRead.mock.calls.map((call) => call[0])).toContain('topic-1')
    expect(rostersRead.mock.calls.map((call) => call[0])).not.toContain('source')
    expect(harness.container.querySelector('[data-testid="member-list-panel"]')?.getAttribute('data-chat-kind')).toBe('topic')
  })

  it.each([false, true])('routes Message from a topic member card to the selected person (mobile=%s)', async (mobile) => {
    shell.mobile = mobile
    const onOpenUserChat = vi.fn()
    const activeChat = chat({ id: 'topic-1', kind: 'topic', name: 'Topic', source_chat_id: 'source' })
    // The topic's roster is read when its members page shows (@@@roster-cell).
    rostersRead.mockImplementation((chatId) => rosterOf(chatId, collab([], [humanItem('owner-1', 'owner'), humanItem('member-1')])))
    await renderWithAppProviders(harness, createNode(ChatSettingsPanel, {
      activeChat, mobile, messages: [], onClose: vi.fn(), currentUserId: 'owner-1', memberProfiles: [], onOpenUserChat,
      onSetNotificationLevel: vi.fn(), onTogglePinned: vi.fn(), groupCollabSnapshot: null,
      groupAgentStatuses: {}, onReloadGroupCollab: vi.fn(), onLeaveGroup: vi.fn(), onDissolveGroup: vi.fn(),
    }), { auth: { id: 'owner-1' }, contacts: { contacts: [] }, chat: { chats: [activeChat], getImRepository: async () => repository, identitiesById: { 'member-1': displayIdentity('member-1', { display_name: '成员乙' }) } } })
    await click(q('[data-testid="group-settings-members"]'))
    await waitForCondition(() => !!q('[data-member-row="member-1"]'), 'topic member')
    await click(q('[data-member-row="member-1"]'))
    await waitForCondition(() => !!q('[data-testid="group-member-profile-menu"]'), 'topic member card')
    await click(q('[data-testid="member-profile-send-message-button"]'))
    expect(onOpenUserChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'member-1', type: 'human' }))
  })

  it('the shared room profile hides Whisper only for the viewer, even if the caller supplies the action', async () => {
    const { MemberProfileCard } = await import('../../../apps/desktop/src/components/MemberProfileCard')
    const onWhisper = vi.fn()
    const member = { id: 'owner-1', displayName: '群主甲', type: 'human', avatar: null, email: null, role: 'owner', profileScope: 'group' } as const
    await renderWithAppProviders(harness, createNode(MemberProfileCard, { member, onWhisper, onFindMessages: vi.fn() }), {
      auth: { id: member.id }, contacts: { contacts: [] },
    })
    expect(q('[data-testid="member-profile-find-messages-button"]')).not.toBeNull()
    expect(harness.container.textContent).not.toContain('悄悄话')
  })

  // A whisper is allowed per message whatever the conversation: a topic participant's card on its members page offers it, as a group's does.
  it.each([false, true])('a participant\'s card on the topic members page offers Whisper and hands it the chosen member (mobile=%s)', async (mobile) => {
    shell.mobile = mobile
    const onWhisper = vi.fn()
    await renderWithAppProviders(harness, createNode(ChatSettingsPanel, {
      activeChat: chat({ id: 'topic-1', kind: 'topic', name: 'Current topic', source_chat_id: 'source' }), mobile,
      messages: [], onClose: vi.fn(),
      onSetNotificationLevel: vi.fn(), onTogglePinned: vi.fn(), memberProfiles: [], currentUserId: 'owner-1', onWhisper,
      groupCollabSnapshot: SNAPSHOT, groupAgentStatuses: {}, onReloadGroupCollab: vi.fn(),
      onLeaveGroup: vi.fn(), onDissolveGroup: vi.fn(),
    } as never), { auth: { id: 'owner-1' }, contacts: { contacts: [] }, chat: { chats: [chat({ id: 'topic-1', kind: 'topic', name: 'Current topic', source_chat_id: 'source' })], getImRepository: async () => repository, identitiesById: { a1: displayIdentity('a1', { type: 'agent', display_name: 'Claude 28', owner_user_id: 'owner-1' }) } } })
    await click(q('[data-testid="group-settings-members"]'))
    await settle()
    await waitForCondition(() => q('[data-member-row="a1"]') !== null, 'the topic participant row')
    await click(q('[data-member-row="a1"]'))
    await waitForCondition(() => q('[data-testid="group-member-profile-menu"]') !== null, 'profile card open')
    const whisper = [...document.querySelectorAll<HTMLElement>('[data-testid="group-member-profile-menu"] button')].find((button) => button.textContent?.trim() === '悄悄话')
    expect(whisper, 'Whisper on a topic participant\'s card').toBeDefined()
    await click(whisper!)
    expect(onWhisper).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' }))
  })
})
