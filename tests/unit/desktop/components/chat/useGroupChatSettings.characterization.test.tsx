// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupChatSettings } from '@gugu/core/shared/types/chat'
import { groupRoleRevision, useGroupChatSettings } from '@/components/chat/useGroupChatSettings'
import { chatService } from '@/lib/chat'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../../support/testHarness'

vi.mock('@/lib/chat', () => ({
  chatService: { getGroupChatSettings: vi.fn(), updateGroupChatSettings: vi.fn() },
}))

const readSettings = vi.mocked(chatService.getGroupChatSettings)
const updateSettings = vi.mocked(chatService.updateGroupChatSettings)

function settingsRow(name: string): GroupChatSettings {
  return {
    id: 'settings-room', public_id: 7, creator_user_id: 'owner-1', name, status: 'active',
    my_role: 'owner', can_manage: true, can_dissolve: true, can_archive_topic: false,
    group_prompt: null, default_agent_type: null, join_token: null, description: null,
    max_members: 100, allow_member_invite: false, invite_link_enabled: false, agent_join_approval: false,
    join_mode: 'approval', avatar_url: null, is_discoverable: false,
    agent_flood_threshold: null, agent_flood_threshold_effective: 5,
  }
}

function SettingsProbe({ chatId, authorityRevision }: { chatId: string | null; authorityRevision: number }) {
  const { settings, error, update } = useGroupChatSettings(chatId, 'owner-1:owner', authorityRevision)
  return createNode(
    'div', null,
    createNode('output', { 'data-role': 'settings' }, settings?.name),
    createNode('output', { 'data-role': 'error' }, error),
    createNode('button', { onClick: () => void update({ allow_member_invite: true }) }, 'Change setting'),
  )
}

describe('group settings hook', () => {
  let ui: ReturnType<typeof createReactHarness>
  beforeEach(() => {
    ui = createReactHarness()
    readSettings.mockReset()
    updateSettings.mockReset()
  })
  afterEach(() => ui.cleanup())

  const render = (chatId: string | null, authorityRevision = 0) =>
    renderWithAppProviders(ui, createNode(SettingsProbe, { chatId, authorityRevision }))
  const settingName = () => ui.container.querySelector('[data-role="settings"]')?.textContent
  const errorText = () => ui.container.querySelector('[data-role="error"]')?.textContent

  it('refreshes on an authority revision even with the same roster roles', async () => {
    readSettings.mockResolvedValueOnce(settingsRow('Before')).mockResolvedValueOnce(settingsRow('After'))
    await render('settings-room')
    await waitForCondition(() => settingName() === 'Before', 'initial room settings')
    await render('settings-room')
    expect(readSettings).toHaveBeenCalledTimes(1)
    await render('settings-room', 1)
    await waitForCondition(() => settingName() === 'After', 'settings after the authority revision')
    expect(readSettings.mock.calls).toEqual([['settings-room'], ['settings-room']])
  })

  it('reports an update before settings load and keeps that error local to the room', async () => {
    readSettings.mockImplementation((chatId) => chatId === 'loading-room'
      ? new Promise<GroupChatSettings>(() => {})
      : Promise.resolve(settingsRow('Next room')))
    await render('loading-room')
    await clickElement(ui.container.querySelector('button')!)
    expect(errorText()).toBeTruthy()
    expect(updateSettings).not.toHaveBeenCalled()

    await render('settings-room')
    await waitForCondition(() => settingName() === 'Next room', 'next room settings')
    expect(errorText()).toBe('')
    expect(updateSettings).not.toHaveBeenCalled()
  })
})

// @@@roster-delta: my settings carry my authority only; others coming, going or changing role read nothing.
describe('the settings revision', () => {
  const room = (...seats: Array<[string, 'owner' | 'admin' | 'member']>) => ({ humans: seats.map(([id, role]) => ({ id, role })), agents: [] }) as never
  it('moves only with my own role', () => {
    const mine = groupRoleRevision(room(['me', 'member'], ['ann', 'owner']), 'me')
    expect(groupRoleRevision(room(['me', 'member'], ['ann', 'owner'], ['bob', 'member']), 'me')).toBe(mine)
    expect(groupRoleRevision(room(['me', 'member']), 'me')).toBe(mine)
    expect(groupRoleRevision(room(['me', 'member'], ['ann', 'admin']), 'me')).toBe(mine)
    expect(groupRoleRevision(room(['me', 'admin'], ['ann', 'owner']), 'me')).not.toBe(mine)
    expect(groupRoleRevision(room(['ann', 'owner']), 'me')).not.toBe(mine)
    expect(groupRoleRevision(null, 'me')).toBeUndefined()
  })
})
