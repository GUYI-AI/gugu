// @vitest-environment jsdom
// gugu-dev#181 群聊画在会话页一块里(blockHost):块的页签条就是头 —— 这里不画群聊头,头上那排图标画进页签条右端那一格,
// The title slot keeps the conversation name; the shared members action owns its count in every layout.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindRoomsFor } from '../../../support/rosterCells'
import { act } from 'react'
import { composerSlotClass, composerSlotInnerClass } from '@gugu/session-chat-ui/composer-layout'
import { ChatAreaPanel } from '../../../../apps/desktop/src/components/ChatAreaPanel'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { chat, clickElement, createNode, createReactHarness, displayIdentity, renderWithAppProviders, waitForCondition, unread } from '../../../support/testHarness'
import { commandRegistry } from '../../../../apps/desktop/src/session/renderer/lib/commands/registry'
import { openImRepository, provideImRepositoryOpener, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { chatTabSlotKey, InChatSlot, installShellSlots, readShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
import { isFolderItem } from '../../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-panel-item'
import { closeChatTab, closeInfoTab, focusedChatTab, infoTabOf, openInfoTab, panelTabsOf, showChatOnly, showChatTab, shownPanelTab } from '../../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-layouts'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { publishChatSummaries } from '../../../../apps/desktop/src/lib/chatSummariesBridge'

const { getImRepositoryMock } = vi.hoisted(() => ({ getImRepositoryMock: vi.fn() }))
const shell = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => shell.mobile, readMobileShell: () => shell.mobile }))

// Solid's DOM renderer runs in the Chromium project; keep the React host/providers real here.
vi.mock('../../../../apps/desktop/src/session/renderer/lib/chat/chat-transcript', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../apps/desktop/src/session/renderer/lib/chat/chat-transcript')>(),
  ChatTranscript: () => null,
}))

vi.mock('../../../../apps/desktop/src/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('../../../../apps/desktop/src/lib/topics', () => ({
  topicService: {
    createTopic: vi.fn(),
    listTopicsOfChat: vi.fn(async () => []),
    getAgentFloodAdjustment: vi.fn(async () => null),
    undoAgentFloodAdjustment: vi.fn(async () => 0),
  },
}))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getMessages: vi.fn(async () => []),
    getGroupCollab: vi.fn(async () => ({
      snapshot: {
        scheduler: { chat_id: 'group-1', paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '2026-10-22T00:00:00.000Z' },
        humans: [
          { id: 'user-1', role: 'owner', type: 'human', account_status: null },
          { id: 'user-2', role: 'member', type: 'human', account_status: null },
        ],
        agents: [], sessions: [],
      },
      identities: [],
    })),
    getOtherMembersReadSeqs: vi.fn(async () => ({})),
    getThreadMessages: vi.fn(async () => []),
    getGroupChatSettings: vi.fn(async () => ({ chat_id: 'group-1', my_role: 'owner', can_manage: true, can_dissolve: true, can_archive_topic: true, max_members: 500, allow_member_invite: true, invite_link_enabled: false, agent_join_approval: false, join_mode: 'open', group_prompt: null, description: null, public_id: null, join_token: null })),
  },
}))

let harness: ReturnType<typeof createReactHarness>
let repository: AccountImRepository
let withdrawOpener = () => {}
let actions: HTMLElement
let title: HTMLElement

let unbindRooms = () => {}
beforeEach(async () => {
  unbindRooms = bindRoomsFor(['user-1'])
  // The assertions use Chinese labels; persist the same locale that settings writes read.
  setLocalePreference('zh-CN')
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  harness = createReactHarness()
  repository = await openImRepository('user-1', { adapter: createMemoryLocalSyncDb() })
  // The chat provider offers its opener to readers outside it (@@@one-opener).
  withdrawOpener = provideImRepositoryOpener('user-1', { open: async () => repository, now: () => repository })
  getImRepositoryMock.mockReset()
  getImRepositoryMock.mockResolvedValue(repository)
  actions = document.body.appendChild(document.createElement('span'))
  title = document.body.appendChild(document.createElement('span'))
})

afterEach(() => { unbindRooms();
  vi.unstubAllGlobals()
  withdrawOpener(); repository.close()
  harness.cleanup()
  actions.remove()
  title.remove()
})

async function renderPanel(blockHost?: { actions: HTMLElement | null; icon?: HTMLElement | null; title: HTMLElement | null; tabs: HTMLElement | null }, kind: 'group' | 'dm' | 'agent' = 'group', mobile = false, inSlot = false, hideRunningStatus = false) {
  shell.mobile = mobile
  const chrome = hideRunningStatus ? { placeholder: 'Chat', attachGlyph: null, hideRunningStatus: true } : undefined
  const panel = createNode(ChatAreaPanel, { openNonce: 0, blockHost, mobile, ...(chrome ? { chrome } : {}) })
  await renderWithAppProviders(harness, inSlot ? createNode(InChatSlot.Provider, { value: true }, panel) : panel, {
    chat: {
      getImRepository: getImRepositoryMock,
      activeChatId: 'group-1',
      activeChat: chat({ id: 'group-1', kind: kind === 'agent' ? 'dm' : kind, name: '设计评审', ...(kind === 'agent' ? { peer_user_id: 'agent-1' } : {}) }),
      identitiesById: { 'user-1': displayIdentity('user-1'), 'user-2': displayIdentity('user-2'), 'agent-1': displayIdentity('agent-1', { type: 'agent', display_name: '设计评审' }) },
      messages: [],
    },
  })
}

const header = () => harness.container.querySelector('[data-chat-area-header]')
const membersButtonIn = (root: ParentNode) => root.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.chatHeaderMembersButton}"]`)

/** 第 16 版: the strip holds only the name; clicking it opens the card, whose 「详情 ›」 opens the info tab. */
async function openDetailsFromCapsule() {
  const capsule = title.querySelector<HTMLElement>('[data-testid="conversation-capsule"]')
  expect(capsule, 'the name in the strip is the capsule').not.toBeNull()
  await clickElement(capsule!)
  const details = document.querySelector<HTMLElement>('[data-testid="conversation-card-details"]')
  expect(details, 'the card offers 详情').not.toBeNull()
  await clickElement(details!)
}

describe('ChatAreaPanel hosted in a block (gugu-dev#181)', () => {
  it('#492 the owner pencil edits the name inside an info portal outside the chat command surface', async () => {
    const slot = document.body.appendChild(document.createElement('div'))
    installShellSlots()
    try {
      await renderPanel({ actions, title, tabs: null })
      await act(async () => { openInfoTab('group-1', 'main') })
      const info = infoTabOf('group-1')!
      await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', info.tabId), slot) })
      await waitForCondition(() => !!slot.querySelector('[data-testid="group-name-edit"]'), 'owner settings loaded')
      const pencil = slot.querySelector<HTMLElement>('[data-testid="group-name-edit"]')!
      commandRegistry.setContext(pencil)
      expect(harness.container.contains(pencil), 'the real tab slot is outside the chat surface').toBe(false)
      await clickElement(pencil)
      expect(slot.querySelector<HTMLInputElement>('input[placeholder="群名称"]')?.value).toBe('设计评审')
    } finally {
      await act(async () => {
        commandRegistry.setContext(document.body)
        const info = infoTabOf('group-1')
        if (info) readShellSlots()?.setSlot(chatTabSlotKey('group-1', info.tabId), null)
        closeInfoTab('group-1')
      })
      slot.remove()
    }
  })

  for (const mobile of [false, true]) {
    it(`#492 ${mobile ? 'phone' : 'desktop block'}: More (phone) / the card's 详情 (desktop) reaches the root of the existing info tab in one action`, async () => {
      const slot = document.body.appendChild(document.createElement('div'))
      installShellSlots()
      try {
        await renderPanel(mobile ? undefined : { actions, title, tabs: null }, 'group', mobile)
        await act(async () => { openInfoTab('group-1', 'members') })
        const info = infoTabOf('group-1')!
        if (!mobile) await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', info.tabId), slot) })
        expect(document.querySelector('[data-group-settings-page="members"]')).not.toBeNull()
        await act(async () => { showChatOnly('group-1') })
        if (mobile) {
          const more = harness.container.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.chatHeaderMoreButton}"]`)
          expect(more, 'More stays reachable independently of installed Apps').not.toBeNull()
          await clickElement(more!)
          const settings = document.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.groupMenuSettings}"]`)
          expect(settings, 'settings is offered independently of installed Apps').not.toBeNull()
          await clickElement(settings!)
        } else {
          await openDetailsFromCapsule()
        }
        expect(infoTabOf('group-1')?.tabId, 'reuse the same info tab').toBe(info.tabId)
        expect(document.querySelector('[data-group-settings-page="main"]'), 'no intermediate members page').not.toBeNull()
        expect(document.querySelector('[data-group-settings-page="members"]')).toBeNull()
      } finally {
        await act(async () => {
          const info = infoTabOf('group-1')
          if (info) readShellSlots()?.setSlot(chatTabSlotKey('group-1', info.tabId), null)
          closeInfoTab('group-1')
        })
        slot.remove()
      }
    })
  }

  it('an empty group keeps its chat column while its info opens beside it', async () => {
    publishChatSummaries([{ id: 'group-1', kind: 'group', ...unread(0), name: 'Settings group', last_message_at: null }])
    try {
      await renderPanel({ actions, title, tabs: null }, 'group', false, true)
      const column = harness.container.querySelector('[data-testid="session-chat-panel"]')
      expect(column, 'an empty group draws the same conversation surface as any group').not.toBeNull()
      expect(harness.container.querySelector('[data-chat-part="empty"]'), 'no separate empty-group page').toBeNull()
      await openDetailsFromCapsule()
      expect(infoTabOf('group-1')?.shown, 'the group info is a tab beside the chat').toBe(true)
      expect(harness.container.contains(column)).toBe(true)
    } finally {
      await act(async () => { closeInfoTab('group-1') })
    }
  })
  it('without blockHost keeps its own header with the title and the action icons', async () => {
    await renderPanel()
    expect(header(), 'chat page / phone / web: the header row is still there').not.toBeNull()
    expect(header()?.textContent).toContain('设计评审')
    expect(membersButtonIn(header()!)).not.toBeNull()
    expect(membersButtonIn(header()!)?.textContent, 'the existing roster feeds the header member action').toContain('2')
    expect(header()?.textContent, 'the title no longer duplicates the member count').not.toContain('(2)')
  })

  it('in a block draws no header and no icon row; only the name goes to the tab slot (第 16 版 one capsule)', async () => {
    await renderPanel({ actions, title, tabs: null })
    expect(header(), 'the block tab strip is the header').toBeNull()
    expect(actions.childElementCount, 'members, topics, Apps and More moved into 详情').toBe(0)
    expect(title.textContent, 'the block title contains only the conversation name').not.toContain('(2)')
    expect(title.textContent).toContain('设计评审')
  })

  // 群信息的成员页由成员入口打开；手机群聊的成员入口在「更多」中。
  for (const layout of ['header', 'block', 'phone'] as const) {
    for (const kind of ['group', 'dm', 'agent'] as const) {
      it(`${layout} ${kind}: this conversation's info opens without installed or pinned Apps`, async () => {
        const hosted = layout === 'block'
        try {
          await renderPanel(hosted ? { actions, title, tabs: null } : undefined, kind, layout === 'phone')
          const root = harness.container
          if (hosted) {
            await openDetailsFromCapsule()
          } else if (kind === 'group' && layout !== 'phone') {
            const members = membersButtonIn(root) as HTMLElement | null
            expect(members).not.toBeNull()
            await clickElement(members!)
          } else {
            const more = root.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.chatHeaderMoreButton}"]`)
            expect(more, 'conversation info is reachable from More').not.toBeNull()
            await clickElement(more!)
            const menu = document.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.groupHeaderMenu}"]`)
            const entry = kind === 'group'
              ? Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []).find(item => item.textContent === '成员列表 (2)')
              : menu?.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.groupMenuSettings}"]`)
            expect(entry).toBeTruthy()
            await clickElement(entry!)
          }
          expect(infoTabOf('group-1')?.info.page).toBe(hosted ? 'main' : kind === 'group' ? 'members' : undefined)
          // Without a strip the tab in front is a page over the chat; in a block it is drawn into its slot (below).
          if (!hosted) expect(harness.container.querySelector('[data-testid="chat-settings-panel"]')).not.toBeNull()
        } finally {
          await act(async () => { closeInfoTab('group-1') })
        }
      })
    }
  }

  it('in a block the info tab is drawn into the slot its strip left, and only its own chat opens it', async () => {
    const slot = document.body.appendChild(document.createElement('div'))
    installShellSlots()
    try {
      await renderPanel({ actions, title, tabs: null })
      await act(async () => { openInfoTab('another-group') })
      expect(infoTabOf('group-1'), 'another chat was named: this chat has no info tab').toBeNull()
      await act(async () => { openInfoTab('group-1') })
      const info = infoTabOf('group-1')!
      expect(info.shown).toBe(true)
      await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', info.tabId), slot) })
      expect(slot.querySelector('[data-testid="chat-settings-panel"]')).not.toBeNull()
      expect(slot.querySelector('[aria-label="关闭"]'), 'the tab is its title and its ×').toBeNull()
    } finally {
      await act(async () => {
        const info = infoTabOf('group-1')
        if (info) readShellSlots()?.setSlot(chatTabSlotKey('group-1', info.tabId), null)
        closeInfoTab('group-1')
        closeInfoTab('another-group')
      })
      slot.remove()
    }
  })

  it('in a block the strip gets the「+」for the group folder and Apps (第 ⑥ 步); the chat page has no strip and none', async () => {
    const tabs = document.body.appendChild(document.createElement('span'))
    await renderPanel({ actions, title, tabs })
    expect(tabs.querySelector('[data-testid="block-panel-plus"]')).not.toBeNull()
    expect(tabs.querySelector('[data-panel-tab]'), 'the panel is closed: no tabs for it').toBeNull()
    tabs.remove()
    await renderPanel()
    expect(document.querySelector('[data-testid="block-panel-plus"]')).toBeNull()
    expect(document.querySelector('[data-panel-tab]')).toBeNull()
  })

  it.each([false, true])('uses one ACP desktop frame with no duplicate host padding (block=%s)', async (block) => {
    await renderPanel(block ? { actions, title, tabs: null } : undefined)
    const composer = harness.container.querySelector<HTMLElement>('[data-chat-composer]')!
    expect(composer.className).toBe('')
    expect(composer.style.padding).toBe('0px')
    const dock = composer.closest('[data-chat-bottom-dock]')!
    expect(dock.classList.contains(composerSlotClass)).toBe(true)
    // 回复条 + 输入框那一层:同一个 ACP 框,自己没有底(owner 10-25),底只在卡上。
    const layer = dock.lastElementChild!
    expect(layer.contains(composer)).toBe(true)
    expect(layer.classList.contains(composerSlotInnerClass)).toBe(true)
    expect(layer.className).not.toMatch(/\bbg-/)
  })

  // owner 10-25:运行条那一行在可能有 agent 跑的会话里始终占位(固定高、没有底),所以运行条出现、消失不改变布局;
  // 底部那一摞浮在消息流上,消息从它后面滚过。和真人的私聊没有运行条,不留这一行。
  it.each([['group', true], ['dm', false]] as const)('reserves the running bar row in a %s chat: %s', async (kind, reserved) => {
    await renderPanel(undefined, kind)
    const dock = harness.container.querySelector<HTMLElement>('[data-chat-bottom-dock]')!
    expect(dock.classList.contains('absolute!')).toBe(true)
    const row = dock.querySelector('[data-running-bar-slot]')
    expect(row !== null).toBe(reserved)
    if (row) expect(dock.firstElementChild!.contains(row)).toBe(true)
  })

  // owner 10-26「这些空白空间」:助理和面板里的任务聊天不显示运行条(assistant-app 10-19),那一行就不该留着 ——
  // 留着就是输入框上面一条 42px 的空带。
  it('reserves no running bar row when the chat hides running status (assistant)', async () => {
    await renderPanel(undefined, 'agent', false, false, true)
    expect(harness.container.querySelector('[data-running-bar-slot]')).toBeNull()
  })

  it('keeps the agent avatar and title in the block strip; the folder is in 详情 (第 16 版)', async () => {
    const slot = document.body.appendChild(document.createElement('div'))
    const infoSlot = document.body.appendChild(document.createElement('div'))
    // The face is the tab's icon, in a slot of its own beside the title (the tab's icon slot, like every tab's).
    const icon = document.body.appendChild(document.createElement('span'))
    installShellSlots()
    let folder: string | undefined
    try {
      await renderPanel({ actions, icon, title, tabs: null }, 'agent')
      expect(title.textContent).toBe('设计评审')
      expect(icon.querySelector('[data-agent]'), 'the tab keeps the agent avatar, as its icon').not.toBeNull()
      expect(header(), 'the strip is the only header').toBeNull()
      expect(actions.childElementCount, 'no icon row beside the name').toBe(0)
      await openDetailsFromCapsule()
      const info = infoTabOf('group-1')!
      await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', info.tabId), infoSlot) })
      await clickElement(infoSlot.querySelector<HTMLElement>('[data-testid="chat-details-folder"]')!)
      const shown = shownPanelTab('group-1')!
      folder = shown.tabId
      expect(isFolderItem(shown.item)).toBe(true)
      await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', folder!), slot) })
      expect(slot.querySelector('[data-testid="group-app-slot"]'), 'the folder item opens its real tab').not.toBeNull()
    } finally {
      await act(async () => {
        if (folder) { readShellSlots()?.setSlot(chatTabSlotKey('group-1', folder), null); closeChatTab('group-1', folder) }
        const info = infoTabOf('group-1')
        if (info) { readShellSlots()?.setSlot(chatTabSlotKey('group-1', info.tabId), null); closeInfoTab('group-1') }
      })
      slot.remove()
      infoSlot.remove()
      icon.remove()
    }
  })

  it('in a block「+」opens the folder as a tab beside the chat, drawn into the slot its strip left (第 ⑥ 步)', async () => {
    const tabs = document.body.appendChild(document.createElement('span'))
    const slot = document.body.appendChild(document.createElement('div'))
    installShellSlots()
    let folder: string | undefined
    try {
      await renderPanel({ actions, title, tabs })
      await act(async () => { tabs.querySelector<HTMLButtonElement>('[data-testid="block-panel-plus"]')!.click() })
      await act(async () => { document.querySelector<HTMLElement>('[role="menuitem"]')!.click() })
      const shown = shownPanelTab('group-1')
      expect(isFolderItem(shown?.item), 'the folder picked from「+」is up beside the chat').toBe(true)
      folder = shown!.tabId
      // The session page's engine leaves a slot for each tab on screen (chat-tab-providers' ShellTabSlots).
      await act(async () => { readShellSlots()!.setSlot(chatTabSlotKey('group-1', folder!), slot) })
      expect(slot.querySelector('[data-testid="group-app-slot"]')).not.toBeNull()
      expect(slot.querySelector('[data-testid="group-app-slot-close"]'), 'in a block the tab is its title and its ×').toBeNull()
      const focused = focusedChatTab('group-1')?.tabId
      await act(async () => { showChatOnly('another-group') })
      expect(focusedChatTab('group-1')?.tabId, 'another chat\'s tab: this one stays').toBe(focused)
      await act(async () => { showChatOnly('group-1') })
      expect(focusedChatTab('group-1')?.kind, 'its own chat\'s tab: the chat is focused').toBe('chat')
      expect(panelTabsOf('group-1').some((tab) => tab.tabId === folder), 'the folder stays open').toBe(true)
      await act(async () => { showChatTab('group-1', folder!) })
      expect(focusedChatTab('group-1')?.tabId, 'its tab brings it back').toBe(folder)
    } finally {
      await act(async () => {
        readShellSlots()?.setSlot(chatTabSlotKey('group-1', folder ?? ''), null)
        if (folder) closeChatTab('group-1', folder)
      })
      slot.remove()
      tabs.remove()
    }
  })

  it('in a block whose slots are not mounted yet still draws no header', async () => {
    await renderPanel({ actions: null, title: null, tabs: null })
    expect(header()).toBeNull()
    expect(membersButtonIn(harness.container)).toBeNull()
  })
})
