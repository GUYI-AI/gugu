// @vitest-environment jsdom
// Drive the actual desktop menu, lazy dialog, planner and adapter. Only the external
// reads and mutations are fixtures. No user workspace or running agent is needed.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MeHost } from '../../../../apps/desktop/src/components/me/MeMenu'
import { ME_SLOT_PREFIX } from '../../../../apps/desktop/src/components/me/MeSlot'
import { installShellSlots, readShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, selectValue, typeInto } from '../../../support/testHarness'

const services = vi.hoisted(() => ({
  save: vi.fn(), remove: vi.fn(), send: vi.fn(), change: vi.fn(),
  rules: 'Old', model: { source: 'default' } as { source: string; modelId?: string },
}))
vi.mock('@/platform', async original => {
  const { platform } = await original<typeof import('@/platform')>()
  return { platform: { ...platform, kind: 'electron' } }
})
vi.mock('@/features/team/menuCredits', () => ({ useTeamMenuCredits: () => null }))
vi.mock('@/lib/billing', async original => ({
  ...await original<object>(), useSpendingPower: () => ({ state: 'unknown' }),
}))
vi.mock('@/session/renderer/features/apps/installed-apps', async original => ({
  ...await original<object>(), useInstalledApps: () => ({ state: 'unknown' }),
}))
vi.mock('@renderer/lib/ui/shortcut', async original => ({
  ...await original<object>(), useHotkeyText: () => () => '',
}))
vi.mock('@/hooks/useReadContacts', () => ({ useReadContacts: () => {} }))
vi.mock('@/lib/sessionPublication', async original => ({
  ...await original<object>(), getRendererSession: () => ({ user: { id: 'owner' }, access_token: 'test' }),
}))
vi.mock('@/lib/rosterChanges', async original => ({
  ...await original<object>(), useRosterCells: () => ({ g: { seats: [{ type: 'agent', user_id: 'a' }] } }),
}))
vi.mock('@/lib/agentPresenceStore', async original => ({
  ...await original<object>(), subscribeAgentPresence: () => () => {},
  getAgentPresenceSnapshot: () => ({ status: 'idle', deviceOnline: true, payload: { deviceId: 'dev', agentType: 'codex' } }),
}))
vi.mock('@/lib/chat', async original => ({
  ...await original<object>(),
  chatService: {
    getGroupChatSettings: async () => ({ group_prompt: services.rules, can_manage: true, status: 'active' }),
    getOrCreateDM: async () => 'dm', sendMessage: services.send,
  },
}))
vi.mock('@/components/chat/useGroupChatSettings', () => ({
  groupSettings: { reread: async () => {}, peek: () => ({ state: 'value', value: { group_prompt: services.rules } }) },
  writeGroupSettings: services.save,
}))
vi.mock('@/session/shared/extensions/app-files-core', async original => ({
  ...await original<object>(),
  readPersonalGroupFiles: async () => ['mine', 'other'].map(id => ({
    id, path: id + '.zip', revision: 'rev', size: 20, created: '2025-01-01', protectedBy: id === 'mine' ? null : 'author',
  })),
  removePersonalGroupFile: services.remove,
}))
vi.mock('@/lib/agentModelReplicas', async original => ({
  ...await original<object>(), agentModelSelection: { at: () => ({ set: () => {} }) },
}))
vi.mock('@/lib/agentModelSelection', async original => ({
  ...await original<object>(), platformProtocolForAgentType: () => null,
  readAgentModelSelection: async () => ({ desired: services.model, applied: services.model }),
  fetchSessionCreateModels: async () => ({ harnessState: 'ready', models: [{ source: 'harness', id: 'm', name: 'Model' }] }),
  setAgentModelSelection: services.change,
}))

installShellSlots()
let harness: ReturnType<typeof createReactHarness>
const slot = document.createElement('div')
const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (label: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.gb button')].find(b => b.textContent === label)
  expect(found, label).toBeDefined()
  return found!
}
const click = async (label: string) => {
  const b = button(label)
  expect(b.disabled, label).toBe(false)
  await clickElement(b)
}
const confirmOne = async (task: string) => {
  const label = '确认' + task + ' · 1'
  expect(button(label).disabled).toBe(true)
  await typeInto(el('[aria-label="确认数量"]'), '1')
  await click(label)
}
const edit = async (value: string) => act(async () => {
  const box = el<HTMLTextAreaElement>('textarea[aria-label="编辑正文"]')
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value)
  box.dispatchEvent(new Event('input', { bubbles: true }))
})
const pick = () => clickElement(el('.gb-list input'))

beforeEach(async () => {
  vi.clearAllMocks()
  services.rules = 'Old'
  services.model = { source: 'default' }
  services.save.mockImplementation(async (_id, patch) => { services.rules = patch.group_prompt; return patch })
  services.change.mockImplementation(async (_id, model) => { services.model = model; return { ok: true, applied: 'hot' } })
  services.remove.mockResolvedValue('removed')
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  document.body.append(slot)
  harness = createReactHarness()
  await renderWithAppProviders(harness, createNode(MeHost, { onTabChange: vi.fn(), pendingContactsCount: 0 }), {
    auth: { id: 'owner', nickname: 'Tester' },
    contacts: {
      contactsStatus: 'ready', groupChatsStatus: 'ready',
      groupChats: [{ id: 'g', kind: 'group', name: 'Alpha', my_role: 'admin', avatar_url: null, is_muted: false }],
      contacts: [{ id: 'a', display_name: 'Ada', avatar: null, type: 'agent', owner_user_id: 'owner' }],
    },
  })
  await act(async () => readShellSlots()!.setSlot(ME_SLOT_PREFIX + 'batch', slot, 'open'))
  await clickElement(el('[data-testid="me-menu-trigger"]'))
  const entry = [...document.querySelectorAll<HTMLElement>('.gg-me-row')].find(row => row.textContent === '批量管理')
  expect(entry, 'desktop batch entry').toBeDefined()
  await clickElement(entry!)
  await act(async () => { await vi.dynamicImportSettled() })
  expect(el('.gb-app[open]')).toBeTruthy()
})
afterEach(async () => {
  await act(async () => readShellSlots()!.setSlot(ME_SLOT_PREFIX + 'batch', null))
  harness?.cleanup()
  slot.remove()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('appends, replaces only after confirmation, then restores the previous complete rules', async () => {
  await pick()
  await edit('Next')
  await click('预演追加群规则 · 1')
  expect(services.save).not.toHaveBeenCalled()
  await click('确认追加群规则 · 1')
  expect(services.rules).toBe('Old\n\nNext')
  await click('完成')
  await clickElement(el('input[name="operation"]:not(:checked)'))
  await edit('Replacement')
  await click('预演覆盖群规则 · 1')
  await confirmOne('覆盖群规则')
  expect(services.rules).toBe('Replacement')
  await click('恢复配置 · 1')
  await confirmOne('恢复配置')
  expect(services.rules).toBe('Old\n\nNext')
})

it('requires a file filter and leaves another author’s file untouched', async () => {
  await click('删除群文件')
  await pick()
  expect(button('预演删除群文件 · 0').disabled).toBe(true)
  await typeInto(el('[aria-label="扩展名"]'), 'zip')
  await click('预演删除群文件 · 1')
  expect(services.remove).not.toHaveBeenCalled()
  await confirmOne('删除群文件')
  expect(services.remove).toHaveBeenCalledExactlyOnceWith('test', 'owner', 'g', 'mine', 'rev', expect.any(Function))
})

it('targets the group without an implicit mention', async () => {
  await click('发消息')
  await pick()
  await edit('Hello {群名}')
  await click('预演发到群聊 · 1')
  expect(services.send).not.toHaveBeenCalled()
  await confirmOne('发到群聊')
  expect(services.send).toHaveBeenCalledExactlyOnceWith('g', 'owner', 'Hello Alpha', expect.any(String), 'text', { toUserIds: [] })
})

it('checks the model readback before offering a follow-up DM', async () => {
  await click('换模型')
  await pick()
  await selectValue(el('[aria-label="codex 目标模型"]'), 'byok:m')
  await click('预演切换模型 · 1')
  expect(services.change).not.toHaveBeenCalled()
  await click('确认切换模型 · 1')
  expect(services.change).toHaveBeenCalledExactlyOnceWith('a', { source: 'byok', modelId: 'm' })
  await click('发给已生效的 1 个')
  await edit('Hello {Agent名}')
  await click('预演发给 Agent · 1')
  await confirmOne('发给 Agent')
  expect(services.send).toHaveBeenCalledExactlyOnceWith('dm', 'owner', 'Hello Ada', expect.any(String), 'text', { toUserIds: ['a'] })
})
