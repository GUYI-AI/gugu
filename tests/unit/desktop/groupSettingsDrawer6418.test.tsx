// @vitest-environment jsdom
//
// @@@6418 群聊设置抽屉改成页面栈 + 即时生效。判据钉的是:
//   ① 没有底部「保存」:开关一拨就调 updateGroupChatSettings,只带那一个字段。
//   ② 写失败回滚到库里的值,并把原因显示出来 —— ❌ 停在一个没写进去的值上。
//   ③ 群管理只对群主/管理员存在(普通成员连入口都没有,不是一排禁用开关)。带正例。
//   ④ 「群成员」「群公告」是设置栈里的一页:页头与其它二级页同一个,返回(含安卓返回键)回到一级页。
//      一级页上没有第二份名单。
//   ⑤ 协作规则在二级页编辑,「完成」才写,写完回到一级页。
//   ⑥ 退出群聊走抽屉内确认,❌ window.confirm。
import { act } from 'react'
import { installRemoteHostsBridge } from '@shared/remote-hosts'
import { APP_SHOW_SESSION_EVENT, folderWorkspace } from '@/session/shared/extensions/app-runtime-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Destructive actions ask first (lib/confirmDanger); here the person confirms.
const confirmDangerMock = vi.hoisted(() => vi.fn(async (_args: unknown) => true))
// The resource read is exercised with its own RPC in ResourceUsage.test.ts.
vi.mock('@/components/usage/ResourceUsage', () => ({ ResourceUsage: () => null }))
vi.mock('../../../apps/desktop/src/lib/confirmDanger', async (original) => ({ ...(await original<object>()), confirmDanger: confirmDangerMock, confirmConversationAction: vi.fn(async () => true) }))
// The panel runs here without the task page's app state (no sessions on this machine): an agent's own group is not known.
vi.mock('../../../apps/desktop/src/session/renderer/features/sidebar/inner-sidebar-scope', async (original) => ({ ...(await original<object>()), agentHomeGroup: () => null }))
import type { GroupChatSettings, GroupCollabSnapshot, GroupMemberItem } from '../../../packages/core/src/shared/types/chat'
import { viewStateCache } from '../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache'
import { chat, createNode, createReactHarness, displayIdentity, renderWithAppProviders, waitForCondition } from '../../support/testHarness'

vi.mock('../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getGroupChatSettings: vi.fn(),
    updateGroupChatSettings: vi.fn(),
    decideGroupJoin: vi.fn(async () => {}),
    uploadGroupAvatar: vi.fn(),
    getAnnouncements: vi.fn(async () => []),
    leaveGroup: vi.fn(async () => {}),
    listMyAgentJoinRequests: vi.fn(async () => new Map()),
  },
}))
const folders = vi.hoisted(() => ({
  path: null as string | null,
  unmount: vi.fn(async () => {}),
  mount: vi.fn(async () => {}),
}))
vi.mock('@/lib/groups/groupMounts', async original => {
  const { useSyncExternalStore } = await import('react')
  const listeners = new Set<() => void>()
  folders.unmount.mockImplementation(async () => {
    folders.path = null
    listeners.forEach(listener => listener())
  })
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  return {
    ...await original<Record<string, unknown>>(),
    useGroupMounts: () => {
      const path = useSyncExternalStore(subscribe, () => folders.path)
      return { state: 'value', value: path ? [{ chatId: 'chat-1', deviceId: 'box', path }] : [], error: null }
    },
    unmountFolder: folders.unmount,
    mountFolder: folders.mount,
  }
})

const shell = vi.hoisted(() => ({ mobile: false }))
const here = vi.hoisted(() => ({ deviceId: null as string | null }))
vi.mock('@/store/thisDevice', async original => {
  const real = await original<typeof import('@/store/thisDevice')>()
  return { ...real, useThisDeviceId: () => here.deviceId ?? real.useThisDeviceId() }
})
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => shell.mobile, readMobileShell: () => shell.mobile }))
vi.mock('../../../apps/desktop/src/lib/topics', () => ({
  topicService: { listTopicsOfChat: vi.fn(async () => []) },
}))

const panels = vi.hoisted(() => ({ openPanelItem: vi.fn() }))
vi.mock('../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-layouts', async (original) => ({ ...(await original<Record<string, unknown>>()), openPanelItem: panels.openPanelItem }))

const { chatService } = await import('../../../apps/desktop/src/lib/chat')
const { GroupMembersSection } = await import('../../../apps/desktop/src/components/chat/GroupMembersSection')
const { GroupAddMembersHost } = await import('../../../apps/desktop/src/components/chat/GroupAddMembersSheet')
const { useGroupChatSettings } = await import('../../../apps/desktop/src/components/chat/useGroupChatSettings')
const { NATIVE_BACK_EVENT } = await import('../../../apps/desktop/src/components/ui/sheetStack')
const getSettings = vi.mocked(chatService.getGroupChatSettings)
const updateSettings = vi.mocked(chatService.updateGroupChatSettings)

function settingsRow(overrides: Partial<GroupChatSettings> = {}): GroupChatSettings {
  return {
    my_role: 'owner', can_manage: true, can_dissolve: true, can_archive_topic: false,
    id: 'chat-1', public_id: 7, creator_user_id: 'owner-1', name: '产品组', status: 'active',
    group_prompt: '先写 spec 再开工\n第二条', default_agent_type: null, join_token: '0123456789abcdef0123456789abcdef', description: null,
    max_members: 100, allow_member_invite: false, agent_join_approval: false,
    join_mode: 'approval', avatar_url: null, is_discoverable: false,
    agent_flood_threshold: null, agent_flood_threshold_effective: 5,
    ...overrides,
  } as GroupChatSettings
}
function humanItem(id: string, role: GroupMemberItem['role'] = 'member'): GroupMemberItem {
  return { id, role, type: 'human', account_status: null }
}
const SNAPSHOT: GroupCollabSnapshot = {
  humans: [humanItem('owner-1', 'owner'), humanItem('member-1')],
  agents: [],
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  // The page stack is kept in the chat's workspace node: each test opens the panel afresh.
  viewStateCache.forget('workspace:'); viewStateCache.forgetMemory('workspace:')
  getSettings.mockResolvedValue(settingsRow())
  vi.mocked(chatService.getAnnouncements).mockResolvedValue([])
})
afterEach(() => { harness.cleanup(); vi.clearAllMocks(); shell.mobile = false; folders.path = null; here.deviceId = null })

async function renderDrawer(viewerId: string, callbacks: Record<string, unknown> = {}, waitForSettings = true, memberSettings: Partial<GroupChatSettings> = {}) {
  if (viewerId !== 'owner-1') getSettings.mockResolvedValue(settingsRow({ my_role: 'member', can_manage: false, can_dissolve: false, ...memberSettings }))
  const props = {
    chat: chat({ id: 'chat-1', kind: 'group', name: '产品组' }),
    snapshot: SNAPSHOT,
    currentUserId: viewerId,
    onReload: vi.fn(async () => {}),
    onClose: vi.fn(),
    onSetNotificationLevel: vi.fn(async () => {}),
    onTogglePinned: vi.fn(async () => {}),
    onLeaveGroup: vi.fn(async () => {}),
    ...callbacks,
  }
  await renderSection(viewerId, props)
  if (waitForSettings) await waitForCondition(() => q('[data-testid="group-settings-rules"]')?.textContent?.includes('先写 spec') === true, 'settings loaded')
  return props
}
async function renderSection(viewerId: string, props: Record<string, unknown>) {
  await renderWithAppProviders(harness, createNode(GroupMembersSection, props as never), {
    auth: { id: viewerId },
    chat: {
      identitiesById: { 'owner-1': displayIdentity('owner-1', { display_name: '群主甲' }), 'member-1': displayIdentity('member-1', { display_name: '成员乙' }) },
      getImRepository: async () => ({ putIdentities: vi.fn(async () => {}) }) as never,
    },
    contacts: { contacts: [] },
  })
}
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null
const page = () => q('[data-group-settings-page]')?.getAttribute('data-group-settings-page')
async function click(element: HTMLElement | null | undefined) {
  expect(element).toBeTruthy()
  await act(async () => { element!.click(); await Promise.resolve(); await Promise.resolve() })
}
const buttonByText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLElement | undefined
const switchByLabel = (label: string) => q(`[data-slot="switch"][aria-label="${label}"]`)

describe('#6418 群聊设置 —— 即时生效', () => {
  it('手机从群资料的二级页返回原处，而不是重新回到顶部', async () => {
    shell.mobile = true
    await renderDrawer('owner-1')
    const body = () => q('[data-testid="group-settings-description"]')!.parentElement!
    body().scrollTop = 237
    body().dispatchEvent(new Event('scroll'))
    await click(q('[data-testid="group-settings-description"]'))
    expect(page()).toBe('description')
    await act(async () => { window.dispatchEvent(new Event(NATIVE_BACK_EVENT)) })
    expect(page()).toBe('main')
    expect(body().scrollTop).toBe(237)
  })

  it('没有「保存」;群管理里拨一个开关就只写那一个字段', async () => {
    updateSettings.mockResolvedValue(settingsRow({ allow_member_invite: true }))
    await renderDrawer('owner-1')
    expect(buttonByText('保存')).toBeUndefined()
    await click(q('[data-testid="group-settings-manage"]'))
    expect(page()).toBe('manage')
    const toggle = switchByLabel('允许普通成员邀请联系人')
    expect(toggle?.getAttribute('aria-checked')).toBe('false')
    await click(toggle)
    expect(updateSettings).toHaveBeenCalledTimes(1)
    expect(updateSettings).toHaveBeenCalledWith('chat-1', { allow_member_invite: true })
    await waitForCondition(() => switchByLabel('允许普通成员邀请联系人')?.getAttribute('aria-checked') === 'true', 'switch on')
  })

  it('写失败:回滚到库里的值,并显示原因', async () => {
    updateSettings.mockRejectedValue(new Error('permission denied'))
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-manage"]'))
    await click(switchByLabel('允许普通成员邀请联系人'))
    await waitForCondition(() => q('[role="alert"]')?.textContent?.includes('permission denied') === true, 'error shown')
    expect(q('[role="alert"]')?.textContent).toContain('permission denied')
    expect(q('[role="alert"] button')).toBeNull()
    expect(switchByLabel('允许普通成员邀请联系人')?.getAttribute('aria-checked')).toBe('false')
  })
})

describe('加入方式:团队群多一档「团队直接进」', () => {
  async function joinModeChoices(overrides: Partial<GroupChatSettings>) {
    getSettings.mockResolvedValue(settingsRow(overrides))
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-manage"]'))
    const select = q('select[aria-label="加入方式"]') as HTMLSelectElement
    return { value: select.value, options: Array.from(select.options, option => option.textContent) }
  }

  it('个人群看不到它', async () => {
    expect(await joinModeChoices({ team_group: false })).toEqual({ value: 'approval', options: ['直接加入', '需审批', '仅邀请'] })
  })

  it('团队群能选,选中的照实显示', async () => {
    expect(await joinModeChoices({ team_group: true, join_mode: 'team' }))
      .toEqual({ value: 'team', options: ['直接加入', '团队直接进', '需审批', '仅邀请'] })
  })

  it('群已不属于团队:按服务端实际放人的「需审批」显示', async () => {
    expect(await joinModeChoices({ team_group: false, join_mode: 'team' }))
      .toEqual({ value: 'approval', options: ['直接加入', '需审批', '仅邀请'] })
  })
})

describe('#6418 群聊设置 —— 并发与非法输入(code review 回归)', () => {
  it('连拨两个开关、响应乱序回来:每次写只认领自己的字段,两个都停在库里的值', async () => {
    const first = { resolve: (_: GroupChatSettings) => {} }
    updateSettings
      .mockImplementationOnce(() => new Promise((resolve) => { first.resolve = resolve }))
      // 第二次写先回来;它的返回里 allow_member_invite 还是旧值 false —— 不许把第一次写的乐观值盖回去。
      .mockImplementationOnce(async () => settingsRow({ agent_join_approval: true }))
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-manage"]'))
    await click(switchByLabel('允许普通成员邀请联系人'))
    await click(switchByLabel('智能体加入需要审批'))
    await waitForCondition(() => switchByLabel('智能体加入需要审批')?.getAttribute('aria-checked') === 'true', 'second on')
    expect(switchByLabel('允许普通成员邀请联系人')?.getAttribute('aria-checked')).toBe('true')
    // 第一次写最后才回来,它的返回里 agent_join_approval 是旧值 false —— 同样不许盖掉第二次写。
    await act(async () => { first.resolve(settingsRow({ allow_member_invite: true })) })
    expect(switchByLabel('允许普通成员邀请联系人')?.getAttribute('aria-checked')).toBe('true')
    expect(switchByLabel('智能体加入需要审批')?.getAttribute('aria-checked')).toBe('true')
  })

  it('设置还没读到时点协作规则不进编辑页(否则空草稿一点「完成」就清掉库里的规则)', async () => {
    getSettings.mockImplementation(() => new Promise(() => {}))
    await renderDrawer('owner-1', {}, false)
    await click(q('[data-testid="group-settings-rules"]'))
    expect(page()).toBe('main')
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('成员上限填空:不发请求、不闪 NaN,提示原因', async () => {
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-manage"]'))
    const input = q('input[type="number"][aria-label="成员上限"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.focus(); input.blur() })
    expect(updateSettings).not.toHaveBeenCalled()
    expect(input.value).not.toContain('NaN')
    expect(q('[role="alert"]')?.textContent).toContain('成员上限必须是')
  })
})

describe('settings follow the viewer authority, not roster object identity', () => {
  it('a roster refresh with the same roles, or someone else\'s role change, keeps the loaded settings; my own role change re-reads them', async () => {
    const props = await renderDrawer('owner-1')
    expect(getSettings).toHaveBeenCalledTimes(1)
    await renderSection('owner-1', { ...props, snapshot: { ...SNAPSHOT, humans: [...SNAPSHOT.humans] } })
    expect(getSettings).toHaveBeenCalledTimes(1)
    expect(q('[data-testid="group-settings-manage"]')).not.toBeNull()
    await renderSection('owner-1', { ...props, snapshot: { ...SNAPSHOT, humans: [humanItem('owner-1', 'owner'), humanItem('member-1', 'admin')] } })
    expect(getSettings).toHaveBeenCalledTimes(1)
    await renderSection('owner-1', { ...props, snapshot: { ...SNAPSHOT, humans: [humanItem('owner-1', 'admin'), humanItem('member-1', 'admin')] } })
    await waitForCondition(() => getSettings.mock.calls.length === 2, 'settings re-read after my role change')
  })
  it('the first roster load after opening is not a role change', async () => {
    const props = await renderDrawer('owner-1', { snapshot: { ...SNAPSHOT, humans: [] } })
    await renderSection('owner-1', { ...props, snapshot: SNAPSHOT })
    expect(getSettings).toHaveBeenCalledTimes(1)
  })
})

describe('settings held above the panel (the chat area): opening the panel reads', () => {
  // As ChatAreaPanel: the hook stays mounted with the chat, the panel comes and goes with its tab.
  function Host({ open, ...props }: { open: boolean } & Record<string, unknown>) {
    const settingsState = useGroupChatSettings('chat-1')
    return open ? createNode(GroupMembersSection, { ...props, settingsState } as never) : null
  }
  const baseProps = {
    chat: chat({ id: 'chat-1', kind: 'group', name: '产品组' }), snapshot: SNAPSHOT, currentUserId: 'owner-1',
    onReload: vi.fn(async () => {}), onClose: vi.fn(), onSetNotificationLevel: vi.fn(async () => {}),
    onTogglePinned: vi.fn(async () => {}), onLeaveGroup: vi.fn(async () => {}),
  }
  // Each open of the tab is a new one (its `at`, as ChatAreaPanel passes it): it starts at the first page.
  let openings = 0, shown = false
  const renderHost = (open: boolean) => {
    const opening = open && !shown ? ++openings : openings
    shown = open
    return renderWithAppProviders(harness, createNode(Host, { ...baseProps, open, opening } as never), {
      auth: { id: 'owner-1' },
      chat: { identitiesById: {}, getImRepository: async () => ({ putIdentities: vi.fn(async () => {}) }) as never },
      contacts: { contacts: [] },
    })
  }
  const rules = () => q('[data-testid="group-settings-rules"]')?.textContent ?? ''

  it.each([
    ['EgressError: egress connect: fixture.invalid', '网络连接失败，请检查网络'],
    ['Unexpected response from fixture.invalid', '操作未完成'],
  ])('keeps internal diagnostics out of a failed read and reloads on retry (%s)', async (message, reason) => {
    getSettings.mockRejectedValue(new Error(message))
    await renderHost(true)
    await waitForCondition(() => !!q('[role="alert"]'), 'failed read')
    expect(q('[role="alert"]')?.textContent).toContain('群设置加载失败：' + reason)
    expect(document.body.textContent).not.toMatch(/egress|fixture\.invalid/i)
    getSettings.mockResolvedValue(settingsRow())
    await click(q('[role="alert"] button'))
    await waitForCondition(() => rules().includes('先写 spec'), 'retried read')
    expect(q('[role="alert"]')).toBeNull()
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('a failed first read recovers when the panel opens, and its error line goes', async () => {
    getSettings.mockRejectedValueOnce(new Error('offline'))
    await renderHost(false)
    await waitForCondition(() => getSettings.mock.calls.length === 1, 'the read on entering the chat')
    await renderHost(true)
    await waitForCondition(() => rules().includes('先写 spec'), 'read again on opening')
    expect(q('[role="alert"]')).toBeNull()
  })

  it('reopening shows what another manager changed meanwhile', async () => {
    await renderHost(true)
    await waitForCondition(() => rules().includes('先写 spec'), 'first open')
    await renderHost(false)
    getSettings.mockResolvedValue(settingsRow({ group_prompt: '另一位管理员改的' }))
    await renderHost(true)
    await waitForCondition(() => rules().includes('另一位管理员改的'), 'the new value on reopening')
  })

  it('a read that started before a write does not put the old value back', async () => {
    await renderHost(true)
    await waitForCondition(() => rules().includes('先写 spec'), 'first open')
    await renderHost(false)
    let finishRead!: (row: GroupChatSettings) => void
    const readsBefore = getSettings.mock.calls.length
    getSettings.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve }))
    updateSettings.mockImplementation(async () => settingsRow({ allow_member_invite: true }))
    await renderHost(true)
    await waitForCondition(() => typeof finishRead === 'function', 'the read on opening is in flight')
    await click(q('[data-testid="group-settings-manage"]'))
    await click(switchByLabel('允许普通成员邀请联系人'))
    await waitForCondition(() => updateSettings.mock.calls.length === 1, 'the write went out')
    getSettings.mockResolvedValue(settingsRow({ allow_member_invite: true }))
    await act(async () => { finishRead(settingsRow()); await Promise.resolve(); await Promise.resolve() })
    expect(switchByLabel('允许普通成员邀请联系人')?.getAttribute('aria-checked')).toBe('true')
    // The opening read and the one read again after the dropped read: the manage page's threshold row reads the same
    // reading (it used to read the settings itself, a third time).
    await waitForCondition(() => getSettings.mock.calls.length === readsBefore + 2, 'the dropped read is read again')
  })

  it('a read that starts while a write is in flight is dropped, then read again when the write returns', async () => {
    await renderHost(true)
    await waitForCondition(() => rules().includes('先写 spec'), 'first open')
    let finishWrite!: (row: GroupChatSettings) => void
    updateSettings.mockImplementation(() => new Promise((resolve) => { finishWrite = resolve }))
    await click(q('[data-testid="group-settings-manage"]'))
    await click(switchByLabel('允许普通成员邀请联系人'))
    await waitForCondition(() => typeof finishWrite === 'function', 'the write is in flight')
    const readsBefore = getSettings.mock.calls.length
    let finishRead!: (row: GroupChatSettings) => void
    getSettings.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve }))
    await renderHost(false)
    await renderHost(true)
    await waitForCondition(() => typeof finishRead === 'function', 'the read started during the write')
    getSettings.mockResolvedValue(settingsRow({ allow_member_invite: true }))
    await act(async () => { finishRead(settingsRow()); await Promise.resolve(); await Promise.resolve() })
    expect(getSettings.mock.calls.length).toBe(readsBefore + 1)
    await act(async () => { finishWrite(settingsRow({ allow_member_invite: true })); await Promise.resolve(); await Promise.resolve() })
    await waitForCondition(() => getSettings.mock.calls.length === readsBefore + 2, 'read again after the write')
  })
})

describe('#6418 群聊设置 —— 谁看得到什么', () => {
  // @@@group-share 链接 / 二维码只在「邀请」那张单里(群头部一步就到),群信息里不再放第二份。
  it('群能用链接进时,群信息里也不另放一份链接(成员和群主都一样)', async () => {
    await renderDrawer('member-1', {}, true, { join_mode: 'open' })
    expect(q('[data-testid="group-invite-link"]')).toBeNull()
  })

  it('普通成员没有「群管理」入口', async () => {
    await renderDrawer('member-1')
    expect(q('[data-testid="group-settings-manage"]')).toBeNull()
  })

  it('反例:群主有「群管理」入口', async () => {
    await renderDrawer('owner-1')
    expect(q('[data-testid="group-settings-manage"]')).not.toBeNull()
  })

  it('一级页上没有成员名单,名单在「群成员」那一页', async () => {
    await renderDrawer('member-1')
    expect(document.querySelector('[data-member-row]')).toBeNull()
    await click(q('[data-testid="group-settings-members"]'))
    expect(page()).toBe('members')
    expect(q('[data-testid="member-list-panel"]')).not.toBeNull()
  })
})

describe('群成员 / 群公告是设置栈里的一页', () => {
  it('uses the same network guidance in group announcements', async () => {
    vi.mocked(chatService.getAnnouncements).mockRejectedValue(new Error('egress timeout: fixture.invalid'))
    await renderDrawer('member-1')
    await click(q('[data-testid="group-settings-announcement"]'))
    await waitForCondition(() => /网络连接失败|fixture\.invalid/.test(document.body.textContent ?? ''), 'announcement failure')
    expect(document.body.textContent).toContain('网络连接失败')
    expect(document.body.textContent).not.toMatch(/egress|fixture\.invalid/i)
  })

  const backButton = () => q('[aria-label="返回"]')
  const closeButton = () => q('[aria-label="关闭"]')

  it.each([
    ['group-settings-members', 'members'],
    ['group-settings-announcement', 'announcement'],
  ])('桌面:%s 进去只有返回(群信息是页签,关它的是页签上的 ×),返回回到一级页', async (testId, target) => {
    const props = await renderDrawer('member-1')
    expect(backButton()).toBeNull()
    expect(closeButton()).toBeNull()
    await click(q(`[data-testid="${testId}"]`))
    expect(page()).toBe(target)
    expect(closeButton()).toBeNull()
    // 标题就在返回钮里:点标题也回去,❌ 只有小箭头可点。
    await click(q('[aria-label="返回"] span'))
    expect(page()).toBe('main')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['group-settings-members', 'members'],
    ['group-settings-announcement', 'announcement'],
  ])('手机:%s 页的安卓返回键回到一级页,再按一次才关设置', async (testId, target) => {
    shell.mobile = true
    const props = await renderDrawer('member-1')
    await click(q(`[data-testid="${testId}"]`))
    expect(page()).toBe(target)
    expect(closeButton()).toBeNull()
    await act(async () => { window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT)) })
    expect(page()).toBe('main')
    expect(props.onClose).not.toHaveBeenCalled()
    await act(async () => { window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT)) })
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('#6418 群聊设置 —— 二级页', () => {
  it('协作规则:「完成」才写,写完回到一级页', async () => {
    updateSettings.mockResolvedValue(settingsRow({ group_prompt: '新的规则' }))
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-rules"]'))
    expect(page()).toBe('rules')
    const textarea = q('textarea') as HTMLTextAreaElement
    expect(textarea.value).toBe('先写 spec 再开工\n第二条')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(textarea, '新的规则')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(updateSettings).not.toHaveBeenCalled()
    await click(buttonByText('完成'))
    expect(updateSettings).toHaveBeenCalledWith('chat-1', { group_prompt: '新的规则' })
    await waitForCondition(() => page() === 'main', 'back to main')
  })

  it('translates a server denial when leaving a group', async () => {
    const onLeaveGroup = vi.fn().mockRejectedValue(new Error('group_not_visible'))
    await renderDrawer('member-1', { onLeaveGroup })
    await click(q('[data-testid="group-settings-exit"]'))
    await click(buttonByText('退出群聊'))
    expect(onLeaveGroup).toHaveBeenCalledOnce()
    expect(q('[role="alert"]')?.textContent).toBe('你已无权访问这段对话。')
  })

  it('退出群聊走抽屉内确认,❌ window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    const props = await renderDrawer('member-1')
    await click(q('[data-testid="group-settings-exit"]'))
    expect(props.onLeaveGroup).not.toHaveBeenCalled()
    const buttons = [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '退出群聊')
    await click(buttons[buttons.length - 1] as HTMLElement)
    expect(props.onLeaveGroup).toHaveBeenCalledTimes(1)
    expect(confirmSpy).not.toHaveBeenCalled()
  })
})

describe('群信息页签直接开在某一页:那一页没有上一层', () => {
  it.each(['members', 'announcement'] as const)('桌面 initialPage=%s:没有返回', async (initialPage) => {
    await renderDrawer('member-1', { initialPage }, false)
    await waitForCondition(() => page() === initialPage, 'opened at its page')
    expect(q('[aria-label="返回"]')).toBeNull()
  })

  it.each(['members', 'announcement'] as const)('手机 initialPage=%s:左上返回与安卓返回键都关掉这一页,❌ 进一级页', async (initialPage) => {
    shell.mobile = true
    const props = await renderDrawer('member-1', { initialPage }, false)
    await waitForCondition(() => page() === initialPage, 'opened at its page')
    await click(q('[aria-label="返回"]'))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    await act(async () => { window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT)) })
    expect(props.onClose).toHaveBeenCalledTimes(2)
    expect(page()).toBe(initialPage)
  })
})

describe('the first page after the header cleanup', () => {
  const text = () => q('[data-group-settings-page]')?.textContent ?? ''
  const picker = () => [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog.textContent?.includes('添加群成员')) ?? null

  it('lists members then the settings; search is not here; leaving sits at the bottom (第 16 版: no danger heading)', async () => {
    await renderDrawer('member-1')
    expect(text()).not.toContain('查找聊天记录')
    const order = ['群成员', '群公告', '协作规则', '群描述', '消息通知', '置顶对话', '退出群聊'].map((label) => [label, text().indexOf(label)] as const)
    expect(order.filter(([, at]) => at < 0), 'every row is on the page').toEqual([])
    expect(order.map(([, at]) => at)).toEqual([...order.map(([, at]) => at)].sort((a, b) => a - b))
  })

  it('keeps the device and folder settings without the group shortcut row', async () => {
    await renderDrawer('member-1')
    expect(q('[data-testid="group-settings-devices-folders"]')).not.toBeNull()
    for (const key of ['search', 'folder', 'apps', 'topics']) {
      expect(q(`[data-testid="chat-details-${key}"]`)).toBeNull()
    }
  })

  it('the 「+」 on the members row is the group add menu; 添加成员 opens the picker over this page and closing it comes back here', async () => {
    // The shell draws the picker (GroupAddMembersHost, mounted once in MainLayout).
    const shell = createReactHarness()
    await renderWithAppProviders(shell, createNode(GroupAddMembersHost), { contacts: {} })
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-members"] [data-group-add-menu]'))
    await waitForCondition(() => q('[data-testid="group-add-members"]') !== null, 'the menu is open')
    expect(page(), 'opening the menu stays on the info page').toBe('main')
    await click(q('[data-testid="group-add-members"]'))
    await waitForCondition(() => picker() !== null, 'the picker is open')
    expect(page(), 'the picker sits over the info page, never the members page').toBe('main')
    await act(async () => { window.dispatchEvent(new CustomEvent(NATIVE_BACK_EVENT)) })
    await waitForCondition(() => picker() === null, 'one back closes the picker')
    expect(page()).toBe('main')
    expect(panels.openPanelItem).not.toHaveBeenCalled()
    shell.cleanup()
  })

  it('opened from the row, the members page has the add menu in its title row and no full-width invite button', async () => {
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-members"]'))
    expect(page()).toBe('members')
    expect(q('[data-testid="member-list-panel"] [data-group-add-menu]')).not.toBeNull()
    expect(q('[data-testid="member-list-invite"]')).toBeNull()
    expect(picker()).toBeNull()
  })
})

it('keeps the mobile description draft after a failed save and retries only that field', async () => {
  shell.mobile = true
  getSettings.mockResolvedValue(settingsRow({ description: 'Before editing' }))
  updateSettings.mockRejectedValueOnce(new Error('Write failed')).mockResolvedValueOnce(settingsRow({ description: 'After editing' }))
  await renderDrawer('owner-1')
  await click(q('[data-testid="group-settings-description"]'))
  const textarea = q('textarea') as HTMLTextAreaElement
  expect(textarea.value).toBe('Before editing')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(textarea, '  After editing  ')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click(buttonByText('完成'))
  await waitForCondition(() => q('[role="alert"]')?.textContent?.includes('Write failed') === true, 'description error')
  expect(page()).toBe('description')
  expect(textarea.value).toBe('  After editing  ')
  await click(buttonByText('完成'))
  await waitForCondition(() => page() === 'main', 'returned after retry')
  expect(updateSettings.mock.calls).toEqual([
    ['chat-1', { description: 'After editing' }],
    ['chat-1', { description: 'After editing' }],
  ])
})

it('shows a saved description to a mobile group member without a write action', async () => {
  shell.mobile = true
  await renderDrawer('member-1', {}, true, { description: 'Saved group description' })
  await click(q('[data-testid="group-settings-description"]'))
  expect(page()).toBe('description')
  expect(q('[data-group-settings-page]')?.textContent).toContain('Saved group description')
  expect(q('textarea')).toBeNull()
  expect(buttonByText('完成')).toBeUndefined()
  expect(updateSettings).not.toHaveBeenCalled()
})


describe('Devices and folders in group settings', () => {
  it('opens the mounted computer folder on desktop, keeping the menu separate', async () => {
    here.deviceId = 'box'
    folders.path = '/srv/work/repo'
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-devices-folders"]'))
    await click(q('button[data-testid="group-folder-open"]'))
    await click(q('[data-testid="group-folder-more"]'))
    expect(panels.openPanelItem).toHaveBeenCalledExactlyOnceWith('chat-1', expect.objectContaining({ kind: 'workspace.main' }), {
      viewState: { root: 'workspace', workspace: folderWorkspace('box', folders.path), folder: null, revealRequest: expect.any(String) },
    })
    expect(folders.unmount).not.toHaveBeenCalled()
  })

  it('puts a summary below rules and opens the grouped desktop page, including removal of its last folder', async () => {
    folders.path = '/srv/work/repo'
    await renderDrawer('owner-1')
    const nav = q('[data-testid="group-settings-devices-folders"]')
    expect(nav?.previousElementSibling?.getAttribute('data-testid')).toBe('group-settings-rules')
    expect(nav?.textContent).toContain('1 台设备，1 个文件夹')
    expect(q('[data-testid="group-folder-row"]')).toBeNull()

    await click(nav)
    expect(page()).toBe('folders')
    expect(q('[data-testid="group-folder-row"]')?.textContent).toContain('repo')
    expect(q('[title="/srv/work/repo"]')?.textContent).toBe('/srv/work/repo')
    expect(q('[data-testid="group-folder-open"]')).toBeNull()
    await click(q('[title="/srv/work/repo"]'))
    expect(panels.openPanelItem).not.toHaveBeenCalled()
    await click(q('[data-testid="group-folder-more"]'))
    await click(q('[role="menuitem"]'))
    expect(folders.unmount).toHaveBeenCalledExactlyOnceWith({ chatId: 'chat-1', deviceId: 'box', path: '/srv/work/repo' })
    expect(q('[data-testid="group-folders-empty"]')?.textContent).toContain('还没有添加文件夹')
    expect(q('[data-testid="group-folder-add"]')).toBeTruthy()
    expect(confirmDangerMock).not.toHaveBeenCalled()
  })

  // Design 12-03 (devices and folders): the open ⋯ menu keeps the row's text clear of it, the empty folder is a 28px
  // faint glyph, and both 「添加文件夹」 buttons carry a 14px plus. The pixels are checked in the app; these are the values.
  it('draws the folder menu, the empty state and the add buttons to the design values', async () => {
    folders.path = '/srv/work/repo'
    await renderDrawer('owner-1')
    await click(q('[data-testid="group-settings-devices-folders"]'))
    expect(q('[data-testid="group-folder-add"] svg')?.getAttribute('width')).toBe('14')
    const more = q('[data-testid="group-folder-more"]')
    await click(more)
    expect(more?.hasAttribute('data-popup-open')).toBe(true)
    const row = q('[data-testid="group-folder-row"]')
    expect([row?.hasAttribute('data-menu-open'), row?.firstElementChild?.className]).toEqual([true, expect.stringContaining('group-data-[menu-open]/row:pe-9')])
    await click(q('[role="menuitem"]'))
    const glyph = q('[data-testid="group-folders-empty"] svg')
    expect([glyph?.getAttribute('width'), glyph?.getAttribute('class')]).toEqual(['28', expect.stringContaining('text-[var(--faint-fg)]')])
    expect(q('[data-testid="group-folder-add"] svg')?.getAttribute('width')).toBe('14')
    // Hint to button 4 + 12 = 16px, on the column's gap and the button: a <p>'s margin is reset away (see the page).
    expect(q('[data-testid="group-folders-empty"]')?.className.split(' ')).toContain('gap-1')
    expect(q('[data-testid="group-folder-add"]')?.className).toContain('mt-3')
    expect([...document.querySelectorAll('[data-testid="group-folders-empty"] p')].map(p => p.className).join(' ')).not.toMatch(/\bm[tb]-/)
  })

  it('shares the device list, disables offline machines, and adds through the selected remote folder picker', async () => {
    const device = (id: string, machineId: string, label: string, isOnline: boolean) => ({
      id, machineId, label, isOnline, directTerminal: false, sessionDigest: null, lastSeenAt: null, platform: 'linux',
    })
    const pickFolder = vi.fn(async () => '/home/remote/selected')
    const devices = [
      device('online-old', 'office', 'Old office installation', false),
      device('online', 'office', 'Office', true),
      device('offline', 'home', 'Home', false),
    ]
    const dispose = installRemoteHostsBridge({
      listDevices: () => devices,
      subscribeDevices: () => () => {},
      pickFolder,
      openAddMachine: () => {},
    })
    try {
      await renderDrawer('owner-1')
      await click(q('[data-testid="group-settings-devices-folders"]'))
      await click(q('[data-testid="group-folder-add"]'))
      const choices = [...document.querySelectorAll<HTMLElement>('[data-testid="group-folder-device"]')]
      // The local row is named once (gugu-dev#2276): 「本机」, no 「这台电脑」 beside it.
      expect(choices.map(choice => choice.textContent)).toEqual(['本机', 'Home离线', 'Office在线'])
      expect(choices[1].getAttribute('aria-disabled')).toBe('true')
      await click(choices[2])
      expect(pickFolder).toHaveBeenCalledExactlyOnceWith('online', '~')
      expect(folders.mount).toHaveBeenCalledExactlyOnceWith({ chatId: 'chat-1', deviceId: 'online', path: '/home/remote/selected' })
    } finally {
      await act(async () => { dispose() })
    }
  })

  it('opens the same grouped page read-only on mobile and keeps the separate chat files entry', async () => {
    shell.mobile = true
    folders.path = '/srv/work/repo'
    await renderDrawer('owner-1')
    expect(q('[data-testid="group-settings-folder"]')).toBeTruthy()
    await click(q('[data-testid="group-settings-devices-folders"]'))
    expect(page()).toBe('folders')
    expect(q('[data-testid="group-folder-row"]')?.textContent).toContain('repo')
    expect(q('[data-testid="group-folder-add"]')).toBeNull()
    expect(q('[data-testid="group-folder-more"]')).toBeNull()
  })

  // Final design 12-13 (03k #23 → #47): on the phone a folder row opens the 「文件夹」 page at that folder; an offline row is still.
  async function tapPhoneFolderRow(): Promise<unknown[]> {
    shell.mobile = true
    folders.path = '/srv/work/repo'
    const opened: unknown[] = []
    const listen = (event: Event) => { opened.push((event as CustomEvent).detail) }
    window.addEventListener(APP_SHOW_SESSION_EVENT, listen)
    try {
      await renderDrawer('owner-1')
      await click(q('[data-testid="group-settings-devices-folders"]'))
      const open = q('[data-testid="group-folder-open"]')
      if (open) await click(open)
      return opened
    } finally {
      window.removeEventListener(APP_SHOW_SESSION_EVENT, listen)
    }
  }

  it('opens the phone folders page from an online folder row', async () => {
    here.deviceId = 'box'
    expect(await tapPhoneFolderRow()).toEqual([{ deviceId: 'box', folder: '/srv/work/repo' }])
    expect(panels.openPanelItem).not.toHaveBeenCalled()
  })

  it('leaves a greyed folder row of a machine not online still on the phone', async () => {
    expect(await tapPhoneFolderRow()).toEqual([])
    expect(q('[data-testid="group-folder-row"]')?.textContent).toContain('repo')
  })
})

it('opens the shared bottom sheet for mobile group rename and commits only from Save', async () => {
  shell.mobile = true
  await renderDrawer('owner-1')
  updateSettings.mockResolvedValue(settingsRow({ name: '更新后的组名' }))
  await click(q('[data-testid="group-name-edit"]'))
  const renameSheet = () => [...document.querySelectorAll('[role="dialog"][data-sheet-mobile="true"]')]
    .find(node => node.querySelector('h2')?.textContent === '修改群名') ?? null
  let editor = renameSheet()
  expect(editor).not.toBeNull()
  await click(buttonByText('取消'))
  expect(updateSettings).not.toHaveBeenCalled()
  await click(q('[data-testid="group-name-edit"]'))
  editor = renameSheet()
  const input = editor!.querySelector<HTMLInputElement>('input')!
  expect(input.value).toBe('产品组')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '更新后的组名')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(updateSettings).not.toHaveBeenCalled()
  await click(buttonByText('保存'))
  expect(updateSettings).toHaveBeenCalledWith('chat-1', { name: '更新后的组名' })
})
