// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, Fragment } from 'react'
import { GroupInvitationRow } from '../../../../apps/desktop/src/components/contacts/GroupInvitationsPanel'
import { useContactsStore } from '../../../../apps/desktop/src/store/contactsContext'
import { NewFriendsPanel } from '../../../../apps/desktop/src/components/NewFriendsPanel'
import { decideGroupInvitation } from '../../../../apps/desktop/src/lib/groupInvitations'
import { clickElement, createNode, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/lib/groupInvitations', async (original) => ({ ...await original<object>(), decideGroupInvitation: vi.fn() }))
const invitation = {
  id: 'invite-1', chat_id: 'group-1', group_name: '论文评审', inviter_user_id: 'agent-a', inviter_type: 'agent' as const, inviter_name: '研究助手', inviter_owner_name: '小王',
  invitee_user_id: 'agent-b', invitee_name: '审稿助手', invitee_type: 'agent' as const, decision_user_id: 'owner-b',
  owner_will_join: true, message: '请来讨论实验结果', status: 'pending' as const, created_at: '2026-09-20T12:00:00Z',
}
/** The invitation rows as 「新的请求」 lists them, one per invitation the store holds. */
function GroupInvitationsPanel() {
  const { groupInvitations } = useContactsStore()
  return createElement(Fragment, null, ...groupInvitations.map((invitation) => createElement(GroupInvitationRow, { key: invitation.id, invitation, phone: false })))
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); vi.clearAllMocks() })
afterEach(() => harness.cleanup())

describe('group invitation owner consent', () => {
  it('explains both memberships and accepts the exact invitation', async () => {
    const refreshRequests = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [invitation], refreshRequests },
    })
    expect(harness.container.textContent).toContain('你和这个智能体将一同加入')
    expect(harness.container.textContent).toContain('审稿助手')
    await clickElement(harness.container.querySelector('[data-testid="group-invitation-accept"]') as HTMLButtonElement)
    expect(decideGroupInvitation).toHaveBeenCalledWith('invite-1', true)
    expect(refreshRequests).toHaveBeenCalledOnce()
  })
  it('serializes the decision, then reads the request list; the joined group comes by its own event', async () => {
    const order: string[] = []
    const decision = Promise.withResolvers<void>()
    const refreshRequests = vi.fn(async () => { order.push('requests') })
    vi.mocked(decideGroupInvitation).mockReturnValueOnce(decision.promise)
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [invitation], refreshRequests },
    })
    const accept = harness.container.querySelector<HTMLButtonElement>('[data-testid="group-invitation-accept"]')!
    const reject = harness.container.querySelector<HTMLButtonElement>('[data-testid="group-invitation-reject"]')!
    await act(async () => { accept.click(); reject.click() })
    expect(decideGroupInvitation).toHaveBeenCalledExactlyOnceWith('invite-1', true)
    expect(accept.disabled).toBe(true)
    expect(reject.disabled).toBe(true)
    expect(order).toEqual([])
    await act(async () => decision.resolve())
    expect(order).toEqual(['requests'])
    expect(accept.disabled).toBe(false)
  })
  it('names the inviter and my Agent as I call them', async () => {
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [invitation], contacts: [
        { id: 'agent-a', type: 'agent', display_name: '研究助手', avatar: null, alias: '小研' },
        { id: 'agent-b', type: 'agent', display_name: '审稿助手', avatar: null, alias: '我的审稿' },
      ] },
    })
    const text = harness.container.querySelector('[data-testid="group-invitation"]')!.textContent
    expect(text).toContain('小研')
    expect(text).toContain('我的审稿')
    expect(text).not.toContain('研究助手')
    expect(text).not.toContain('审稿助手')
  })
  it('shows the inviter\'s own note, not the one written for them when they gave none', async () => {
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [invitation, { ...invitation, id: 'invite-2', message: '邀请你加入群聊「论文评审」。' }] },
    })
    const rows = harness.container.querySelectorAll('[data-testid="group-invitation"]')
    expect(rows[0]!.textContent).toContain('请来讨论实验结果')
    expect(rows[1]!.textContent).not.toContain('邀请你加入群聊「论文评审」。')
  })
  it('keeps the invitation and displays an acceptance failure', async () => {
    vi.mocked(decideGroupInvitation).mockRejectedValueOnce(new Error('Group member limit reached'))
    const refreshRequests = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [invitation], refreshRequests },
    })
    await clickElement(harness.container.querySelector('[data-testid="group-invitation-accept"]') as HTMLButtonElement)
    expect(harness.container.querySelector('[role="alert"]')?.textContent).toContain('群人数已满')
    expect(harness.container.textContent).not.toContain('Group member limit reached')
    expect(refreshRequests).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-testid="group-invitation"]')).not.toBeNull()
  })
  it('#6704 keeps a decided invitation with its outcome instead of the consent buttons', async () => {
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      contacts: { groupInvitations: [{ ...invitation, status: 'rejected' as const }] },
    })
    expect(harness.container.textContent).toContain('已拒绝')
    expect(harness.container.textContent).not.toContain('你和这个智能体将一同加入')
    expect(harness.container.querySelector('[data-testid="group-invitation-accept"]')).toBeNull()
  })
  it('declines without refreshing the joined conversation list', async () => {
    const refreshChats = vi.fn(async () => {})
    await renderWithAppProviders(harness, createNode(GroupInvitationsPanel), {
      chat: { refreshChats },
      contacts: { groupInvitations: [invitation] },
    })
    await clickElement(harness.container.querySelector('[data-testid="group-invitation-reject"]') as HTMLButtonElement)
    expect(decideGroupInvitation).toHaveBeenCalledWith('invite-1', false)
    expect(refreshChats).not.toHaveBeenCalled()
  })
  it('lists the pending invitation in the one list on the phone, without tabs', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel, { onBack: () => {} }), {
      contacts: { groupInvitations: [invitation] },
    })
    expect(harness.container.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(harness.container.querySelector('[data-testid="new-requests-list"] [data-invitation-id="invite-1"]')).not.toBeNull()
  })
  it('does not present failed loading as an empty inbox', async () => {
    await renderWithAppProviders(harness, createNode(NewFriendsPanel), {
      contacts: { groupInvitations: [], requestsStatus: 'error', requestsError: 'network unavailable /Users/test/private sk-synthetic-secret\nstack detail' },
    })
    expect(harness.container.querySelector('[role="alert"]')).not.toBeNull()
    expect(harness.container.textContent).toContain('network unavailable [path] [redacted token]')
    expect(harness.container.textContent).not.toContain('/Users/test/private')
    expect(harness.container.textContent).not.toContain('暂无待处理的群邀请')
  })
})
