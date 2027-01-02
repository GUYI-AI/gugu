import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ListRow } from '@/components/ui/ListRow'
import { useAgentGroupDrop } from '@/components/chat/chatList/useAgentGroupDrop'
import '@/styles/tokens.css'

const api = vi.hoisted(() => ({ confirm: vi.fn(), invite: vi.fn(), notify: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/groups/inviteConfirm', () => ({ confirmInvite: api.confirm }))
vi.mock('@/lib/chat', () => ({ chatService: { inviteGroupMember: api.invite } }))
vi.mock('@/hooks/useRoomCollab', () => ({ groupRoster: { peekValue: () => undefined, refresh: vi.fn() } }))
vi.mock('@/lib/agentJoinRequests', () => ({ myAgentJoinRequests: { peekValue: () => undefined, refresh: api.refresh } }))
vi.mock('@/lib/notices', () => ({ notify: api.notify }))
vi.mock('@/lib/groupAgentJoinService', () => ({ groupJoinError: (error: Error) => error }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

function Rows() {
  return <div {...useAgentGroupDrop(new Set(['mine']))}>
    <ListRow draggable data-testid="agent" data-drag-agent="mine" data-drag-name="Alice" title="Alice" />
    <ListRow draggable data-testid="other" data-drag-agent="other" data-drag-name="Bob" title="Bob" />
    <ListRow data-testid="group" data-chat-kind="group" data-chat-id="g" data-drop-group="Group" title="Group" />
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
