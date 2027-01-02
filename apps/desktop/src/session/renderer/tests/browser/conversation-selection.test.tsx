import { IdentityDetailSlot } from '@/components/IdentityDetailSlot'
import { act } from 'react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { chat, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import { readShellSlots } from '@/lib/shellSlots'
import { CHAT_LIST_SLOT_KEY } from '@/lib/sidebarChatsBridge'
import { notifyKeyLayers } from '@renderer/lib/commands/key-layers'

const actions = vi.hoisted(() => ({
  read: vi.fn(async (_agents: { id: string }[]) => ({ groups: [], unread: [] })),
  confirm: vi.fn(async (_agents: { id: string }[]) => null),
}))
vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://127.0.0.1:9', getSupabaseAnonKey: () => 'test-only' }))
vi.mock('@/store/devicesContext', async original => ({ ...await original<object>(), useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async original => ({ ...await original<object>(), useAgentDisplayStatuses: () => ({}) }))
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }))
vi.mock('@/components/chat/selection/batchAgentModels', () => ({ readBatchModelMenu: actions.read, setBatchModel: vi.fn() }))
vi.mock('@/lib/archiveOwnedAgent', async original => ({ ...await original<object>(), confirmOwnedAgentsArchive: actions.confirm }))

const { ChatListSlotHost } = await import('@/components/ChatListSlotHost')
await import('@renderer/lib/stores/app-state')

const row = (id: string) => document.querySelector<HTMLElement>(`[data-chat-row="${id}"]`)!
const action = (id: string) => document.querySelector<HTMLElement>(`[data-testid="conversation-${id}"]`)
const waitFor = (id: string) => until(id, () => !!action(id))
const dismissed = () => until('the menu closed', () => !document.querySelector('[role=menu]'))
const chosen = () => Array.from(document.querySelectorAll('[data-chat-row][aria-selected=true]'), e => e.getAttribute('data-chat-row')).sort()
const click = (element: HTMLElement) => act(async () => { await userEvent.click(element) })
const press = (key: string) => act(async () => { await userEvent.keyboard(key) })
const right = (id: string) => act(async () => { await userEvent.click(row(id), { button: 'right' }) })
// The session sidebar and the shell render in separate roots. Supply only their shared DOM slots here.
const slots = ['chat-selection-head', CHAT_LIST_SLOT_KEY, 'chat-selection-foot']
const ids = ['a', 'b', 'c', 'd']
const fixture = (id: string, index: number) => chat({
  id, kind: 'group', name: id, avatar: null, is_pinned: id === 'a', marked_unread: id === 'b',
  last_message_at: new Date(Date.now() - index * 60000).toISOString(),
})
let ui: ReturnType<typeof createReactHarness>
let sidebar: HTMLElement

beforeAll(async () => { await i18n.changeLanguage('en-US') })
afterEach(() => {
  ui?.cleanup()
  sidebar?.remove()
  for (const key of slots) readShellSlots()!.setSlot(key, null)
})

async function select(agents = false) {
  await page.viewport(1024, 640)
  ui = createReactHarness()
  sidebar = document.body.appendChild(document.createElement('aside'))
  sidebar.style.cssText = 'display:flex;flex-direction:column;width:360px;height:580px'
  for (const key of slots) {
    const slot = sidebar.appendChild(document.createElement('div'))
    if (key === CHAT_LIST_SLOT_KEY) slot.style.cssText = 'flex:1;overflow-y:auto'
    readShellSlots()!.setSlot(key, slot)
  }
  const pinChat = vi.fn(async () => {})
  const removeOwnedAgent = vi.fn(async () => {})
  const chats = ids.map(fixture).map(c => agents ? { ...c, name: '', kind: 'dm' as const, peer_user_id: c.id } : c)
  const peers = agents ? Object.fromEntries(ids.map(id => [id, displayIdentity(id, { type: 'agent', device_id: id === 'c' ? null : 'device' })])) : {}
  await renderWithAppProviders(ui, <ChatListSlotHost />, {
    auth: null, contacts: { removeOwnedAgent }, chat: { chats, pinChat, identitiesById: peers, profilesById: peers },
  })
  await until('four conversations', () => !!row('d'))
  await right('b')
  await waitFor('row-select')
  await click(action('row-select')!)
  await waitFor('batch-bar')
  await dismissed()
  await click(row('a'))
  return { pinChat, removeOwnedAgent }
}

it('keeps the batch on right-click and changes its members only on an explicit choice', async () => {
  const { pinChat } = await select()
  await right('a')
  expect(action('batch-menu-pin')).not.toBeNull()
  expect(chosen()).toEqual(['a', 'b'])
  expect(action('batch-menu-pin')?.querySelector('.gg-menu-item-mark')?.textContent).toBe('1')
  expect(action('batch-menu-read')?.querySelector('.gg-menu-item-mark')?.textContent).toBe('1')
  expect(action('batch-menu-model')).toBeNull()
  expect(action('batch-menu-archive')).toBeNull()
  await click(action('batch-menu-pin')!)
  await dismissed()
  expect(pinChat.mock.calls).toEqual([['b', true]])
  await right('c')
  await waitFor('batch-add')
  expect(action('batch-menu-pin')).toBeNull()
  expect(chosen()).toEqual(['a', 'b'])
  await press('{Escape}')
  await dismissed()
  expect(chosen()).toEqual(['a', 'b'])
  await right('c')
  await waitFor('batch-add')
  await click(action('batch-add')!)
  await dismissed()
  expect(chosen()).toEqual(['a', 'b', 'c'])
  await right('d')
  await waitFor('batch-only')
  await click(action('batch-only')!)
  await dismissed()
  expect(chosen()).toEqual(['d'])
})

it('moves shortcuts into More on the rail and keeps keyboard selection and cancellation', async ({ onTestFinished }) => {
  const key = (event: KeyboardEvent) => notifyKeyLayers(document, event)
  document.addEventListener('keydown', key)
  onTestFinished(() => document.removeEventListener('keydown', key))
  const { pinChat } = await select()
  await act(async () => { await i18n.changeLanguage('zh-CN') })
  onTestFinished(async () => { await i18n.changeLanguage('en-US') })
  sidebar.style.width = '204px'
  await until('the second shortcut moved to More', () => !!action('batch-pin')!.closest('[inert]'))
  const counter = action('selection-header')!.querySelector('[role=status]')!
  expect(counter.textContent).toContain(i18n.t('chatList.desktopSelectedCount', { ns: 'messaging', count: 2 }))
  expect(counter.hasAttribute('data-compact')).toBe(false)
  expect(action('batch-read')!.closest('[inert]')).toBeNull()
  sidebar.style.width = '68px'
  sidebar.dataset.sidebarRail = ''
  await until('both shortcuts moved to More', () => !!action('batch-read')!.closest('[inert]'))
  expect(counter.hasAttribute('data-compact')).toBe(true)
  const heading = action('selection-header')!
  expect(heading.offsetWidth).toBeLessThanOrEqual(68)
  expect(heading.scrollWidth).toBe(heading.clientWidth)
  await act(async () => action('batch-more')!.focus())
  await press('{Enter}')
  await waitFor('batch-menu-pin')
  await click(action('batch-menu-pin')!)
  await dismissed()
  expect(pinChat.mock.calls).toEqual([['b', true]])
  await act(async () => row('a').focus())
  await press('{Shift>}{F10}{/Shift}')
  await waitFor('batch-menu-pin')
  await press('{Escape}')
  await dismissed()
  expect(chosen()).toEqual(['a', 'b'])
  await press('{Enter}')
  expect(chosen()).toEqual(['b'])
  await press(' ')
  expect(chosen()).toEqual(['a', 'b'])
  await press('{Escape}')
  await until('selection ended', () => !action('batch-bar'))
  await right('b')
  await waitFor('row-select')
  await click(action('row-select')!)
  await waitFor('selection-header')
  const [selectAll, cancel] = action('selection-header')!.querySelectorAll('button')
  await act(async () => selectAll!.focus())
  await press('{Enter}')
  expect(chosen()).toEqual(ids)
  await act(async () => cancel!.focus())
  await press(' ')
  expect(action('batch-bar')).toBeNull()
})

it('uses the same eligible agents from either model entry and keeps archive confirmation', async ({ onTestFinished }) => {
  onTestFinished(installOwnedAgentEntry({ owns: id => id !== 'd', open: () => false }))
  const { removeOwnedAgent } = await select(true)
  await click(action('batch-model')!)
  await waitFor('batch-model-menu')
  await press('{Escape}')
  await dismissed()
  await click(row('c'))
  await click(row('d'))
  await right('b')
  await waitFor('batch-menu-model')
  expect(action('batch-menu-model')?.textContent).toContain('2')
  expect(action('batch-menu-archive')?.textContent).toContain('3')
  await act(async () => { await userEvent.hover(action('batch-menu-model')!) })
  await waitFor('batch-model-menu')
  expect(actions.read.mock.calls.map(([targets]) => targets.map(t => t.id).sort())).toEqual([['a', 'b'], ['a', 'b']])
  await press('{Escape}')
  await until('model submenu closed', () => !action('batch-model-menu'))
  await click(action('batch-menu-archive')!)
  await dismissed()
  expect(actions.confirm.mock.calls.map(([targets]) => targets.map(t => t.id).sort())).toEqual([['a', 'b', 'c']])
  expect(removeOwnedAgent).not.toHaveBeenCalled()
  expect(chosen()).toEqual(ids)
})

it('mounts no identity targets without a directory detail provider', async () => {
  const rows = createReactHarness()
  const slots = readShellSlots()!
  const snapshot = slots.getSlots()
  try {
    await rows.render(<IdentityDetailSlot id="agent" placement="list" />)
    expect(rows.container.childElementCount).toBe(0)
    expect(slots.identityDetails).toBeUndefined()
    expect(slots.getSlots()).toBe(snapshot)
  } finally { rows.cleanup() }
})
