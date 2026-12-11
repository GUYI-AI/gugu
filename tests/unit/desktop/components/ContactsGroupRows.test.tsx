// @vitest-environment jsdom
// 通讯录群组页:群行说里面有谁(人 / Agent)、最近一次动静与未读,按动静排;
// 点开的抽屉就是群资料(群号、成员数、成员按人 / Agent 分开),❌ 大头像、❌「群类型」。群的文件夹只在群详情的「文件夹」一节。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { ChatItem, Device } from '@gugu/core/shared/types/chat'
import { ContactsPanel } from '../../../../apps/desktop/src/components/ContactsPanel'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { DevicesContext } from '../../../../apps/desktop/src/store/devicesContext'
import type { DisplayIdentity } from '../../../../apps/desktop/src/lib/displayIdentity'
import { clickElement, createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { bindMembers } from '../../../support/rosterCells'
import { GroupChatRow } from '../../../../apps/desktop/src/components/contacts/ContactDetail'

vi.mock('../../../../apps/desktop/src/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))

let harness: ReturnType<typeof createReactHarness>
let unbindRosters = () => {}
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); unbindRosters() })

const identity = (id: string, type: 'human' | 'agent', display_name: string) => ({ id, type, display_name, avatar: null, owner_user_id: type === 'agent' ? 'someone' : null, device_id: null, created_at: null }) as unknown as DisplayIdentity
const identities = [identity('owner-1', 'human', 'Owner'), identity('alice', 'human', 'Alice'), identity('coder', 'agent', 'Coder'), identity('review', 'agent', 'Review')]
const rosters: Record<string, string[]> = {}
const chat = (id: string, name: string, members: string[], lastMessageAt: string | null, count = 0) => (rosters[id] = members, {
  id, name, kind: 'group', status: 'active', created_at: '2026-11-01T00:00:00Z', last_message_at: lastMessageAt,
  last_message_preview: null, first_unread: count ? { message_id: 'unread-1', seq: 1 } : null, calls: count, first_call: null, is_pinned: false, is_muted: false,
}) as unknown as ChatItem
const chats = [
  chat('old', 'Old group', ['owner-1', 'alice'], '2026-11-10T00:00:00Z'),
  chat('desk', 'Desk', ['owner-1', 'coder', 'review'], '2026-11-21T09:00:00Z', 3),
  chat('quiet', 'Quiet', ['owner-1'], null),
]
const device = { device_id: 'mini', label: 'mac-mini', is_current_device: false, is_online: true } as unknown as Device

async function render({ mobile = false, groupChats = chats, onOpenGroupChat = vi.fn() } = {}) {
  const node = createElement(DevicesContext.Provider, { value: { devices: [device], loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] } }, createNode(ContactsPanel, { mobile, onOpenGroupChat }))
  unbindRosters()
  unbindRosters = bindMembers('owner-1', rosters)
  await renderWithAppProviders(harness, node, { shellTab: 'contacts',
    auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' },
    contacts: { contacts: [], groupChats: groupChats.map((c) => ({ id: c.id, kind: 'group' as const, name: c.name, avatar_url: null, is_muted: false })) },
    chat: { chats: groupChats, identitiesById: Object.fromEntries(identities.map((i) => [i.id, i])) },
  })
  if (mobile) {
    await clickElement([...harness.container.querySelectorAll('button')]
      .find((button) => [...button.children].some((child) => child.textContent === '群组'))!)
  } else {
    await clickElement(harness.container.querySelector('[data-testid="contacts-section-nav"][data-section-key="groups"]') as HTMLElement)
  }
}
const row = (id: string) => harness.container.querySelector(`[data-testid="contacts-section-pane"] [data-group-id="${id}"]`) as HTMLElement

describe('contacts Groups page', () => {
  it('rows say who is inside, the last activity and unread; newest activity first', async () => {
    await render()
    const ids = [...harness.container.querySelectorAll<HTMLElement>('[data-testid="contacts-section-pane"] [data-group-id]')].map((r) => r.dataset.groupId)
    expect(ids).toEqual(['desk', 'old', 'quiet'])
    expect(row('desk').textContent).toContain('1 人 · 2 个智能体')
    expect(row('desk').querySelector('[data-slot="chip"][data-shape="count"]')?.textContent).toBe('3')
    expect(row('desk').hasAttribute('data-emphasis')).toBe(true)
    expect(row('old').textContent).toContain('2 人')
    expect(row('old').textContent).not.toContain('智能体')
    expect(row('old').textContent).not.toContain('名成员')
  })

  it('the drawer is the group profile: member count, no project-group label, no invented group type', async () => {
    await render()
    await clickElement(row('desk'))
    const drawer = harness.container.querySelector('[data-testid="contacts-detail-drawer"]') as HTMLElement
    expect(drawer.textContent).toContain('3 位成员')
    expect(drawer.textContent).not.toContain('项目群')
    expect(drawer.textContent).not.toContain('群类型')
    expect(drawer.textContent).toContain('发消息')
  })

  it('on mobile, selects a group only after tapping its row and returns to the list from its profile', async () => {
    const onOpenGroupChat = vi.fn()
    await render({ mobile: true, onOpenGroupChat })
    const listRow = () => harness.container.querySelector<HTMLElement>('[data-common-group-card="desk"]')
    expect(listRow()?.hasAttribute('data-selected')).toBe(false)
    await clickElement(listRow()!)
    expect(listRow()).toBeNull()
    const send = [...harness.container.querySelectorAll('button')].find((button) => button.textContent === '发消息')
    await clickElement(send!)
    expect(onOpenGroupChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'desk' }))

    await clickElement(harness.container.querySelector<HTMLElement>('button[aria-label="返回群聊列表"]')!)
    expect(listRow()?.hasAttribute('data-selected')).toBe(false)
  })

  it('on mobile, offers group creation when the list is empty', async () => {
    await render({ mobile: true, groupChats: [] })
    expect(harness.container.querySelector('[data-common-group-card]')).toBeNull()
    expect(harness.container.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.contactsGroupEmptyAction}"]`)).toBeTruthy()
  })
})

// @@@roster-cell — a group row (common groups, search) says how many sit in it from the roster cell, not from a count
// copied onto the row: the cell moves, the row says the new number.
describe('a group row counts its roster cell', () => {
  it('says the length of the cell, and follows it', async () => {
    const group = { id: 'desk', kind: 'group' as const, name: 'Desk', avatar_url: null, is_muted: false }
    const draw = (seats: string[]) => { unbindRosters(); unbindRosters = bindMembers('user-1', { desk: seats }); return renderWithAppProviders(harness, createNode(GroupChatRow, { group, selected: false, onSelect: () => {} }), {
      chat: { chats, identitiesById: {} },
    }) }
    await draw(['owner-1', 'coder', 'review'])
    expect(harness.container.textContent).toContain('3 位成员')
    harness.cleanup(); harness = createReactHarness()
    await draw(['owner-1', 'coder', 'review', 'alice'])
    expect(harness.container.textContent).toContain('4 位成员')
  })
})
