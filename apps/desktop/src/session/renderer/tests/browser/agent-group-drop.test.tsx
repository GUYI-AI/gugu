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
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, args?: { agent?: string }) => key === 'group.inviteConfirm.release' ? 'Invite ' + args?.agent : key }) }))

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
})

test('keeps the source stationary and restores a group preview on leave and cancellation', async () => {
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
  const drag = (target: Element, type: string, x = 50) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: 40 }))
  drag(row, 'dragstart')
  const badge = document.querySelector<HTMLElement>('.gg-agent-drag-preview')!
  expect(badge.textContent).toBe('A')
  expect(getComputedStyle(badge, '::after').content).toContain('+')
  drag(group, 'dragover', 90)
  expect(badge.getBoundingClientRect().left).toBeGreaterThan(90)
  expect(row.getBoundingClientRect().top).toBe(initial.top)
  expect(group.querySelector('[data-invite-preview]')?.getAttribute('data-invite-preview')).toBe('Invite Alice')
  expect(getComputedStyle(subtitle).display).toBe('none')
  drag(group, 'dragleave')
  expect(group.querySelector('[data-invite-preview]')).toBeNull()
  expect(getComputedStyle(subtitle).display).not.toBe('none')
  expect(subtitle.textContent).toBe('Last message')
  drag(group, 'dragover')
  drag(row, 'dragend')
  expect(badge.isConnected).toBe(false)
  expect(group.querySelector('[data-invite-preview]')).toBeNull()
  expect(api.confirm).not.toHaveBeenCalled()
})
