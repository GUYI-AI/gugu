// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentSettingsModal } from '../../../../apps/desktop/src/components/agentsettings/AgentSettingsModal'
import {
  clearAgentDisplayStatusOverrides,
  setAgentDisplayStatusOverride,
} from '../../../support/agentDisplayStatusTestDouble'
import {
  clickElement,
  contactWithProfile,
  createNode,
  createReactHarness,
  renderWithAppProviders,
  waitForCondition,
} from '../../../support/testHarness'
// The archive choice modal and host resolution live in archiveOwnedAgent; this test pins the settings
// container boundary, so the confirmation stands in as "owner confirmed with the default checked option".
const { confirmOwnedAgentArchiveMock, readMobileShell } = vi.hoisted(() => ({
  confirmOwnedAgentArchiveMock: vi.fn(),
  readMobileShell: vi.fn(() => false),
}))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', () => ({ confirmOwnedAgentArchive: confirmOwnedAgentArchiveMock }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: readMobileShell }))
// The agent's detail page also reads whether it answers people it cannot reply to (identity.users): off here.
vi.mock('../../../../apps/desktop/src/lib/contacts', async (original) => {
  const module = await original<typeof import('../../../../apps/desktop/src/lib/contacts')>()
  return { ...module, contactsService: { ...module.contactsService, readAgentFailureAutoReply: async () => false } }
})
vi.mock(
  '../../../../apps/desktop/src/hooks/useAgentDisplayStatus',
  () => import('../../../support/agentDisplayStatusTestDouble'),
)
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  readMobileShell.mockReset().mockReturnValue(false)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  confirmOwnedAgentArchiveMock.mockReset().mockImplementation(
    async (id: string, _name: string, archive: (id: string, options: { removeSocialIdentity: boolean }) => Promise<void>) => {
      await archive(id, { removeSocialIdentity: true })
      return true
    },
  )
})

afterEach(() => {
  clearAgentDisplayStatusOverrides()
  harness.cleanup()
})
const ownedAgent = contactWithProfile({
  id: 'agent-1',
  display_name: 'Lifecycle Agent',
  type: 'agent',
  owner_user_id: 'owner-1',
})
describe('AgentSettingsModal removed lifecycle boundary (#2219)', () => {
  it('closes the settings container immediately after archiving succeeds', async () => {
    const removeOwnedAgent = vi.fn(async () => {})
    const onClose = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(AgentSettingsModal, { agent: ownedAgent, onClose }),
      {
        auth: { id: 'owner-1' },
        contacts: { removeOwnedAgent },
      },
    )
    const deleteButton = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent === '归档智能体',
    ) as HTMLButtonElement | undefined
    expect(deleteButton, 'active owned agent exposes the real settings delete path').toBeTruthy()
    await clickElement(deleteButton!)
    expect(confirmOwnedAgentArchiveMock).toHaveBeenCalledExactlyOnceWith('agent-1', 'Lifecycle Agent', removeOwnedAgent)
    expect(window.confirm).not.toHaveBeenCalled()
    await waitForCondition(() => removeOwnedAgent.mock.calls.length === 1, 'agent archive should finish')
    expect(removeOwnedAgent).toHaveBeenCalledWith('agent-1', { removeSocialIdentity: true })
    expect(onClose, 'successful archive must exit the live settings container').toHaveBeenCalledOnce()
  })
  it('keeps the settings container open when the owner dismisses the archive choice', async () => {
    confirmOwnedAgentArchiveMock.mockResolvedValue(false)
    const removeOwnedAgent = vi.fn(async () => {})
    const onClose = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(AgentSettingsModal, { agent: ownedAgent, onClose }),
      { auth: { id: 'owner-1' }, contacts: { removeOwnedAgent } },
    )
    const archiveButton = Array.from(document.body.querySelectorAll('button')).find(
      (button) => button.textContent === '归档智能体',
    ) as HTMLButtonElement | undefined
    await clickElement(archiveButton!)
    await waitForCondition(() => confirmOwnedAgentArchiveMock.mock.calls.length === 1, 'archive choice should open')
    expect(removeOwnedAgent).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
  it('does not mount live settings panes once presence is removed', async () => {
    setAgentDisplayStatusOverride(ownedAgent.id, 'removed')
    const onClose = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(AgentSettingsModal, { agent: ownedAgent, onClose }),
      { auth: { id: 'owner-1' }, contacts: {} },
    )
    await waitForCondition(() => onClose.mock.calls.length === 1, 'removed lifecycle should close its stale opener')
    expect(document.body.querySelector('[data-testid="agent-settings-modal"]')).toBeNull()
    expect(document.body.textContent).not.toContain('定时任务')
    expect(document.body.textContent).not.toContain('聊天记录')
    expect(document.body.textContent).not.toContain('分享')
  })
})

describe('AgentSettingsModal navigation', () => {
  it('falls back to the profile when a non-owner opens the webhook tab', async () => {
    await renderWithAppProviders(
      harness,
      createNode(AgentSettingsModal, { agent: ownedAgent, initialTab: 'webhooks' }),
      { auth: { id: 'viewer-1' }, contacts: {} },
    )
    const modal = document.body.querySelector('[data-testid="agent-settings-modal"]')
    expect(modal?.querySelector('[data-active-tab]')?.getAttribute('data-active-tab')).toBe('profile')
    expect(modal?.querySelector('[data-testid="agent-settings-webhooks"]')).toBeNull()
  })

  it('returns from a mobile tab to its navigation before closing the settings', async () => {
    readMobileShell.mockReturnValue(true)
    const onClose = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(AgentSettingsModal, { agent: ownedAgent, initialTab: 'tasks', onClose }),
      { auth: { id: 'owner-1' }, contacts: {} },
    )
    const modal = document.body.querySelector('[data-testid="agent-settings-modal"]')
    const nav = modal?.querySelector('nav')
    const detail = modal?.querySelector<HTMLElement>('[data-active-tab]')
    expect(detail?.dataset.activeTab).toBe('tasks')
    expect(detail?.style.display).toBe('block')
    expect(nav?.style.display).toBe('none')

    await clickElement(modal!.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!)
    expect(nav?.style.display).toBe('flex')
    expect(detail?.style.display).toBe('none')
    expect(onClose).not.toHaveBeenCalled()

    await clickElement(nav!.querySelector('button')!)
    expect(nav?.style.display).toBe('none')
    expect(detail?.dataset.activeTab).toBe('profile')
    expect(detail?.style.display).toBe('flex')

    await clickElement(modal!.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!)
    await clickElement(modal!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!)
    expect(onClose).toHaveBeenCalledOnce()
  })
})