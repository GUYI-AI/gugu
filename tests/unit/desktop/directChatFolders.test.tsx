// @vitest-environment jsdom
//
// A private chat's info has the same devices and folders entry as a group's: one row with the summary that opens the
// folders page. The desktop page can remove a folder; the phone only reads it.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat, createNode, createReactHarness, renderWithAppProviders } from '../../support/testHarness'

const folders = vi.hoisted(() => ({ path: null as string | null }))
vi.mock('@/lib/groups/groupMounts', async original => ({
  ...await original<Record<string, unknown>>(),
  useGroupMounts: () => ({ state: 'value', value: folders.path ? [{ chatId: 'chat-1', deviceId: 'box', path: folders.path }] : [], error: null }),
}))
vi.mock('../../../apps/desktop/src/lib/topics', () => ({
  topicService: { listTopicsOfChat: vi.fn(async () => []) },
}))

const { ChatSettingsPanel } = await import('../../../apps/desktop/src/components/chat/ChatSettingsPanel')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); folders.path = '/srv/work/repo' })
afterEach(() => { harness.cleanup(); vi.clearAllMocks(); folders.path = null })

async function renderPanel(mobile: boolean) {
  const props = {
    mobile,
    activeChat: chat({ id: 'chat-1', kind: 'dm', name: 'Ada' }),
    messages: [],
    onClose: vi.fn(),
    onSetNotificationLevel: vi.fn(async () => {}),
    onTogglePinned: vi.fn(async () => {}),
    memberProfiles: [],
    currentUserId: 'owner-1',
    groupCollabSnapshot: null,
    groupAgentStatuses: {},
    onReloadGroupCollab: vi.fn(async () => {}),
    onLeaveGroup: vi.fn(async () => {}),
    onDissolveGroup: vi.fn(async () => {}),
  }
  await renderWithAppProviders(harness, createNode(ChatSettingsPanel, props as never), {
    auth: { id: 'owner-1' },
    contacts: { contacts: [] },
  })
}
const q = (selector: string) => document.querySelector(selector) as HTMLElement | null
async function click(element: HTMLElement | null) {
  expect(element).toBeTruthy()
  await act(async () => { element!.click(); await Promise.resolve(); await Promise.resolve() })
}

describe('private chat devices and folders', () => {
  it('desktop: the row shows the summary and opens the folders page, which can remove a folder and go back', async () => {
    await renderPanel(false)
    const row = q('[data-testid="group-settings-devices-folders"]')
    expect(row?.textContent).toContain('1 台设备，1 个文件夹')
    expect(q('[data-testid="group-folder-row"]')).toBeNull()

    await click(row)
    expect(q('[data-group-settings-page]')?.getAttribute('data-group-settings-page')).toBe('folders')
    expect(q('[data-testid="group-folder-row"]')?.textContent).toContain('repo')
    expect(q('[data-testid="group-folder-more"]')).toBeTruthy()

    await click(q('[aria-label="返回"]'))
    expect(q('[data-testid="group-settings-devices-folders"]')).toBeTruthy()
  })

  it('phone: the same row opens a read-only folders page', async () => {
    await renderPanel(true)
    await click(q('[data-testid="group-settings-devices-folders"]'))
    expect(q('[data-testid="group-folder-row"]')?.textContent).toContain('repo')
    expect(q('[data-testid="group-folder-more"]')).toBeNull()
    expect(q('[data-testid="group-folder-add"]')).toBeNull()
  })
})
