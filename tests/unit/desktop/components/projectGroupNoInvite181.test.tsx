// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupChatSettings } from '../../../../packages/core/src/shared/types/chat'
import { act } from 'react'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

const projectGroups = new Set<string>()
// The member picker reads the contacts again when it opens (contactRelations): answered as the context holds them, and the
// IM library they are filed in is not opened here.
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({
  ...await original<object>(), openedImRepository: async () => ({ putIdentities: async () => undefined }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/projects/stores/project-groups-store', () => ({
  projectGroupsStore: { projectOfChat: (chatId: string) => (projectGroups.has(chatId) ? 'project-1' : undefined) },
}))
vi.mock('../../../../apps/desktop/src/components/chat/GroupAgentFloodSettings', () => ({ GroupAgentFloodSettings: () => null }))

const { contactsService } = await import('../../../../apps/desktop/src/lib/contacts')
const { chatService } = await import('../../../../apps/desktop/src/lib/chat')
const { GroupSettingsManagePage } = await import('../../../../apps/desktop/src/components/chat/GroupSettingsManagePage')
const { AddGroupMembers } = await import('../../../../apps/desktop/src/components/chat/AddGroupMembers')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); projectGroups.clear(); vi.spyOn(contactsService, 'getContacts').mockResolvedValue([]) })
afterEach(() => { harness.cleanup() })

const settings = {
  max_members: 500, allow_member_invite: true, invite_link_enabled: true, agent_join_approval: false, join_mode: 'open',
  name: 'Group', public_id: 9, join_token: '5f0c6a523a1e4f6e9a572d1b0c8e4f11',
} as unknown as GroupChatSettings
const REASON = '项目群只有你和你的 agent。要与其他人协作，请在对话中新建群聊。'
const manage = (chatId: string) => createNode(GroupSettingsManagePage, {
  chatId, settings, totalMembers: 1, onUpdate: vi.fn(async () => true),
})

describe('mounted folders do not change group invitations', () => {
  it('offers the join controls for a group with mounted folders', async () => {
    projectGroups.add('pg')
    await renderWithAppProviders(harness, manage('pg'))
    expect(harness.container.textContent).toContain('邀请链接')
    expect(harness.container.querySelector('select')).not.toBeNull()
  })

  it('positive control: an ordinary group keeps them', async () => {
    await renderWithAppProviders(harness, manage('ordinary'))
    expect(harness.container.textContent).not.toContain(REASON)
    expect(harness.container.textContent).toContain('邀请链接')
    expect(harness.container.querySelector('select')).not.toBeNull()
  })

  it('the member picker says why its people page is empty', async () => {
    projectGroups.add('pg')
    await renderWithAppProviders(harness, createNode(AddGroupMembers, {
      chatId: 'pg', snapshot: { humans: [], agents: [] } as never, settings: { ...settings, invite_link_enabled: false }, canInviteHumans: false, humanDeniedHint: REASON,
      onClose: vi.fn(), onReload: vi.fn(async () => {}),
    }))
    // It does not open on people (your own agents still join); the people source says why it is empty.
    expect(document.body.textContent).not.toContain(REASON)
    await act(async () => { document.querySelector<HTMLElement>('[data-picker-source="people"]')!.click() })
    expect(document.querySelector(`[data-testid="${AUTOMATION_TEST_IDS.groupMembersPickerHumanDenied}"]`)?.textContent).toBe(REASON)
    expect(document.querySelector('[data-testid="group-invite-link"]')).toBeNull()
  })

  it('positive control: an ordinary group\'s invite sheet carries the link and the QR', async () => {
    await renderWithAppProviders(harness, createNode(AddGroupMembers, {
      chatId: 'ordinary', snapshot: { humans: [], agents: [] } as never, settings, canInviteHumans: true,
      onClose: vi.fn(), onReload: vi.fn(async () => {}),
    }), { contacts: {} })
    expect(document.querySelector('[data-testid="group-invite-copy-link"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="group-invite-qr"]')).not.toBeNull()
    // Contacts loaded and nobody to pick: the picker folds away and the share is the sheet's body.
    await waitForCondition(() => document.querySelector('[data-picker-empty]') !== null, 'the empty picker never folded away')
    expect(document.querySelector('[data-testid="group-invite-link"]')?.getAttribute('data-layout')).toBe('main')
  })
})

it('keeps only the failed invite selected and retries it without closing on a pending invite', async () => {
  const chatId = 'group-retry'
  const users = ['review', 'retry'].map(id => ({ id, display_name: id, avatar: null, bio: null }))
  const invites = vi.spyOn(chatService, 'inviteGroupMember')
    .mockResolvedValueOnce({ status: 'pending_approval', chat_id: chatId })
    .mockRejectedValueOnce(new Error('Invitation temporarily blocked'))
    .mockResolvedValueOnce({ status: 'pending', chat_id: chatId })
  const readRequests = vi.spyOn(chatService, 'listMyAgentJoinRequests').mockResolvedValue(new Map())
  const onClose = vi.fn()
  const onReload = vi.fn(async () => {})
  await renderWithAppProviders(harness, createNode(AddGroupMembers, {
    chatId, snapshot: { humans: [], agents: [], tasks: [], scheduler: {
      chat_id: chatId, paused: false, queue_count: 0, blocked_count: 0, summary: null, updated_at: '2026-01-01T00:00:00Z',
    } }, settings: null, canInviteHumans: true, initialSelectedIds: ['review', 'retry'], onClose, onReload,
  }), { contacts: { contacts: users } })

  const confirm = (count: number) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="member-picker"] button')]
    .find(button => button.textContent === `添加 ${count} 位成员` && !button.disabled)
  await act(async () => confirm(2)!.click())
  expect(document.querySelector('[data-testid="member-picker"] [role="alert"]')?.textContent).toContain('1 人添加失败')
  expect(invites.mock.calls).toEqual([[chatId, 'review'], [chatId, 'retry']])
  expect(readRequests).toHaveBeenCalledWith(chatId)
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => confirm(1)!.click())
  expect(invites.mock.calls).toEqual([[chatId, 'review'], [chatId, 'retry'], [chatId, 'retry']])
  expect(onReload).toHaveBeenCalledTimes(2)
  expect(document.querySelector('[data-testid="member-picker"] [role="status"]')?.textContent).toContain('已发送 1 个邀请')
  expect(onClose).not.toHaveBeenCalled()
})
