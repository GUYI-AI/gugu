// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { ContactDetail, GroupChatRow } from '../../../../apps/desktop/src/components/contacts/ContactDetail'
import { GroupChatDetailPane } from '../../../../apps/desktop/src/components/contacts/GroupChatDetailPane'
import { announceRosterCells, bindRosters } from '../../../../apps/desktop/src/lib/rosterChanges'
import type { Roster } from '../../../../apps/desktop/src/lib/sync/listAnswers'
import type { ContactsLoadStatus } from '../../../../apps/desktop/src/store/contactsContext'
import { contactWithProfile, createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))

const group = { id: 'desk', kind: 'group' as const, name: 'Desk', avatar_url: null, is_muted: false }
const agent = contactWithProfile({ id: 'bot', type: 'agent', owner_user_id: 'other', desired_status: null, })
const seats = (...ids: string[]): Roster => ({ chat_id: group.id, v: 1, seats: ids.map(user_id => ({ user_id, type: 'human', role: null, listen_mode: null, joined_seq: 0, last_read_seq: 0 })) })
let view: ReturnType<typeof createReactHarness>
let unbind: () => void
afterEach(() => { view.cleanup(); unbind() })

function setup() {
  view = createReactHarness()
  let room: Roster | null | undefined
  let failed = false
  const listeners = new Set<() => void>()
  const cells = {
    get: (id: string) => id === group.id ? room : undefined,
    failed: (id: string) => id === group.id && failed,
    look: (_ids: readonly string[], listener?: () => void) => {
      if (listener) listeners.add(listener)
      return () => { if (listener) listeners.delete(listener) }
    },
    read: () => new Promise<never>(() => {}), stop: () => {},
  }
  unbind = bindRosters('user-1', cells)
  return {
    fail: () => act(() => { failed = true; listeners.forEach(listener => listener()) }),
    answer: (next: Roster | null) => act(() => { room = next; failed = false; announceRosterCells('user-1', [group.id]) }),
  }
}

function renderContact(groupChats = [group], groupChatsStatus: ContactsLoadStatus = 'ready', requested = false) {
  return renderWithAppProviders(view, createNode(ContactDetail, {
    contact: agent, humanContacts: [], groupChats, mobile: true, sentRequestIds: new Set(requested ? [agent.id] : []),
    requestingAgentId: null, onRequestAgent: vi.fn(), onSetAgentPublic: vi.fn(), onSetAgentDesiredStatus: vi.fn(), onOpenGroupChat: vi.fn(),
  }), { contacts: { groupChats, groupChatsStatus } })
}
const text = () => view.container.textContent
const actions = () => [...view.container.querySelectorAll('button')].map(button => button.textContent)

it('does not offer a join or claim no common room before the answer, including failure and retry', async () => {
  const cell = setup()
  await renderContact()
  expect(text()).not.toContain('暂无共同群聊')
  expect(actions()).not.toContain('申请加入')
  expect(view.container.querySelector('[data-unknown]')).not.toBeNull()
  await cell.fail()
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('加载失败')
  expect(actions()).not.toContain('申请加入')
  await cell.answer(seats('user-1'))
  expect(text()).toContain('暂无共同群聊')
  expect(actions()).toContain('申请加入')
  await cell.answer(seats('user-1', agent.id))
  expect(actions()).toContain('打开群聊')
  expect(text()).toContain('2 位成员')
  await cell.fail()
  expect(actions()).toContain('打开群聊')
  expect(text()).not.toContain('加载失败')
  await act(() => unbind())
  expect(text()).not.toContain('打开群聊')
  expect(actions()).not.toContain('申请加入')
})

it('keeps the proven common group even when another group has not answered', async () => {
  const cell = setup()
  await renderContact([group, { ...group, id: 'late' }])
  await cell.answer(seats('user-1', agent.id))
  expect(actions()).toContain('打开群聊')
  expect(text()).toContain('2 位成员')
})

it('a no-seat answer is settled, not an unread cell', async () => {
  const cell = setup()
  await renderContact()
  await cell.answer(null)
  expect(text()).toContain('暂无共同群聊')
  expect(actions()).toContain('申请加入')
})

it.each(['loading', 'error'] as const)('the group list itself is %s, not empty', async (state) => {
  setup()
  await renderContact([], state, true)
  expect(text()).not.toContain('暂无共同群聊')
  expect(text()).toContain('已申请')
  if (state === 'error') expect(text()).toContain('加载失败')
  else expect(view.container.querySelector('[data-unknown]')).not.toBeNull()
})

it.each(['row', 'detail'])('group %s counts only a known roster', async (kind) => {
  const cell = setup()
  await renderWithAppProviders(view, kind === 'row'
    ? createNode(GroupChatRow, { group, selected: false, onSelect: vi.fn() })
    : createNode(GroupChatDetailPane, { group, mobile: true }))
  expect(text()).not.toContain('0 位成员')
  expect(view.container.querySelector('[data-unknown]')).not.toBeNull()
  await cell.fail()
  expect(text()).toContain('加载失败')
  await cell.answer(seats('user-1', 'alice'))
  expect(text()).toContain('2 位成员')
  await cell.answer(null)
  expect(text()).not.toContain('0 位成员')
  expect(text()).not.toContain('2 位成员')
})
