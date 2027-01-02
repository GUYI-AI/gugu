import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ListRow } from '@/components/ui/ListRow'
import { useAgentGroupDrop } from '@/components/chat/chatList/useAgentGroupDrop'
import '@/styles/tokens.css'
import '@/styles/desktop-shell.css'

const api = vi.hoisted(() => ({ confirm: vi.fn(), invite: vi.fn(), notify: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/groups/inviteConfirm', () => ({ confirmInvite: api.confirm }))
vi.mock('@/lib/chat', () => ({ chatService: { inviteGroupMember: api.invite } }))
vi.mock('@/hooks/useRoomCollab', () => ({ groupRoster: { peekValue: () => undefined, refresh: vi.fn() } }))
vi.mock('@/lib/agentJoinRequests', () => ({ myAgentJoinRequests: { peekValue: () => undefined, refresh: api.refresh } }))
vi.mock('@/lib/notices', () => ({ notify: api.notify }))
vi.mock('@/lib/groupAgentJoinService', () => ({ groupJoinError: (error: Error) => error }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key === 'group.inviteConfirm.release' ? 'Drop to invite' : key }) }))

function Rows() {
  return <div {...useAgentGroupDrop(new Set(['mine']))}>
    <ListRow draggable data-testid="agent" data-drag-agent="mine" data-drag-name="Alice" title="Alice" leading={<span style={{ width: 36, height: 36 }}>A</span>} />
    <ListRow draggable data-testid="other" data-drag-agent="other" data-drag-name="Bob" title="Bob" />
    <ListRow data-testid="group" data-chat-kind="group" data-chat-id="g" data-drop-group="Group" title="Group" subtitle="Last message" />
  </div>
}
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
afterEach(() => { root.unmount(); host.remove(); vi.resetAllMocks() })

test('dragging to a group ignores an unowned agent, honors cancellation and reports a pending request', async () => {
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<Rows />)
  const drop = (id: string) => userEvent.dragAndDrop(page.getByTestId(id), page.getByTestId('group'))
  await drop('other')
  expect(api.confirm).not.toHaveBeenCalled()
  api.confirm.mockResolvedValueOnce(null)
  await drop('agent')
  expect(api.confirm).toHaveBeenCalledWith('g', ['mine'], 'add', 'Alice')
  expect(api.invite).not.toHaveBeenCalled()
  api.confirm.mockResolvedValueOnce({ confirmed: false })
  api.invite.mockResolvedValueOnce({ status: 'pending_approval' })
  await drop('agent')
  expect(api.invite).toHaveBeenCalledExactlyOnceWith('g', 'mine', false)
  expect(api.refresh).toHaveBeenCalledWith('g')
  expect(api.notify).toHaveBeenCalledWith({ title: 'group.picker.pendingApproval', tier: 'info' })
  expect(host.querySelector('[data-agent-drop]')).toBeNull()
  expect(document.querySelector('.gg-agent-drag-preview')).toBeNull()
})

test('keeps both rows intact and shows the hint beside the avatar only over a group', async () => {
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<Rows />)
  const agent = page.getByTestId('agent')
  await expect.element(agent).toBeVisible()
  const row = agent.element()
  const group = page.getByTestId('group').element()
  const subtitle = group.querySelector('.gg-list-row-subtitle')!
  const initial = row.getBoundingClientRect()
  const dataTransfer = new DataTransfer()
  const drag = (target: Element, type: string, x = 50) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: target.getBoundingClientRect().bottom - 1 }))
  drag(row, 'dragstart')
  const badge = document.querySelector<HTMLElement>('.gg-agent-drag-preview')!
  const hint = badge.querySelector<HTMLElement>('.gg-agent-drag-hint')!
  expect(badge.querySelector('.gg-list-row-leading')?.textContent).toBe('A')
  expect(hint).not.toBeVisible()
  expect(getComputedStyle(badge, '::after').content).toContain('+')
  drag(group, 'dragover', 90)
  expect(badge.getBoundingClientRect().left).toBeGreaterThan(90)
  expect(row.getBoundingClientRect().top).toBe(initial.top)
  expect(group).toHaveAttribute('data-agent-drop')
  expect(group.querySelector('.gg-list-row-title')).toHaveTextContent('Group')
  expect(subtitle).toBeVisible()
  expect(subtitle.textContent).toBe('Last message')
  expect(hint).toBeVisible()
  expect(hint.textContent).toBe('Drop to invite')
  const bounds = group.getBoundingClientRect()
  const tip = hint.getBoundingClientRect()
  expect(tip.bottom <= bounds.top || tip.top >= bounds.bottom).toBe(true)
  expect(hint.getBoundingClientRect().left).toBeGreaterThan(badge.getBoundingClientRect().right)
  drag(group, 'dragover', window.innerWidth - 5)
  expect(hint.getBoundingClientRect().right).toBeLessThan(badge.getBoundingClientRect().left)
  drag(group, 'dragleave')
  expect(hint).not.toBeVisible()
  expect(group).not.toHaveAttribute('data-agent-drop')
  expect(subtitle).toBeVisible()
  drag(group, 'dragover')
  expect(hint).toBeVisible()
  drag(row, 'dragend')
  expect(badge.isConnected).toBe(false)
  expect(group).not.toHaveAttribute('data-agent-drop')
  expect(api.confirm).not.toHaveBeenCalled()
})
