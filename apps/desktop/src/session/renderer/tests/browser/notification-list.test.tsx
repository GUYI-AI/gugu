import { act, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SidebarTab } from '@gugu/core/shared/enums/sidebarTabModels'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatListPanel } from '@/components/ChatListPanel'
import { ContactsPanel } from '@/components/ContactsPanel'
import { useToast } from '@/components/toastContext'
import { useQrScan } from '@/layouts/mainLayout/useQrScan'
import { NeedsYouHost } from '@/components/needsYou/NeedsYouHost'
import { SidebarOneListFoot } from '@renderer/features/sidebar/sidebar-one-list-chrome'
import { installShellSlots } from '@/lib/shellSlots'
import { addEntry, entryOf, setRequestNotifications } from '@/lib/notification-center'
import { passwordVault } from '@/lib/passwordBetaNotifications'
import { i18n } from '@/i18n'
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { pressSystemBack } from '../../../../../../../tests/support/systemBack'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const state = vi.hoisted(() => ({ mobile: false }))
const markSeen = vi.hoisted(() => vi.fn(async () => {}))
const followLink = vi.hoisted(() => vi.fn())
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), followLink }))
vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/platform', async original => {
  const module = await original<typeof import('@/platform')>()
  return { ...module, platform: { ...module.platform, get kind() { return state.mobile ? 'capacitor' : 'electron' } } }
})
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async original => ({ ...await original<object>(), useAgentDisplayStatuses: () => ({}) }))
vi.mock('@/components/AddFriendSearch', () => ({ AddFriendSearch: () => null }))
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } })
vi.mock('@renderer/lib/layout/layout-provider', () => ({ SIDEBAR_RAIL_PX: 68, sidebarRailTextOpacity: () => 1, useSidebarProgressFollow: () => ({ current: null }), useLeftRailLayout: () => false, useWorkspaceLayoutContext: () => ({ isLeftOpen: true, toggleLeft: vi.fn() }) }))
// The one list's head (the desktop bell's place) reads where the task page is; the search box beside the bell is not this case's.
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ currentView: 'home' }), isCurrentView: (current: string, view: string) => current === view }))
vi.mock('@renderer/features/sidebar/sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => null }))
// The unit integration covers the real directory. These layout cases keep all 100 pending tasks stable.
const tasks = vi.hoisted(() => Array.from({ length: 100 }, (_, index) => ({ conversationId: `task-${index}`, title: `Task ${index}`,
  status: { status: 'needs_user', detail: 'approval' }, agentStatus: 'needs_user', unseen: true, lastInteractedAt: new Date(Date.now() - index * 1000).toISOString() })))
vi.mock('@/components/needsYou/useNeedsYouSessions', () => ({
  markNeedsYouSessionSeen: markSeen,
  useNeedsYouSessions: () => ({ error: null, hosts: [{ deviceId: 'host', machine: 'Host', local: false, phoneHost: false, journal: true, sessions: tasks }],
    rows: tasks.map(session => ({ deviceId: 'host', machine: 'Host', local: false, phoneHost: false, session })) }),
}))
// The host's journal: each task's wait, once, after the cursor this bell already holds for it (seeded below).
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({ ...await original<typeof import('@/components/session-watch/sessionpage-rpc')>(), machineRpc: () => ({ sessions: {
  attentionEvents: async (after: number | null) => after !== 0 ? { events: [], cursor: 100, more: false } : { cursor: 100, more: false,
    events: tasks.map((task, index) => ({ event_id: task.conversationId, seq: index + 1, at: Date.parse(task.lastInteractedAt), session_id: task.conversationId,
      status: 'needs_user', detail: 'approval', unseen: true, title: task.title, agentUserId: null })) },
} }) }))
localStorage.setItem('gugu.notifications.v2:user-1', JSON.stringify({ entries: [], cursors: { host: 0 } }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en-US')
  delete (window as unknown as Record<string, unknown>).__GUGU_SIDEBAR_NOTIFICATIONS_OPEN__
  installShellSlots()
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup() })

it('the phone\'s list header keeps its bell/badge inside the pane and retains chat scroll', async () => {
  state.mobile = true
  const width = 320
  await page.viewport(width, 844)
  harness.container.style.cssText = `width:${width}px;height:700px;display:flex`
  harness.container.setAttribute('data-phone-shell', '')
  await renderWithAppProviders(harness, <><ChatListPanel mobile /><NeedsYouHost /></>, {
    chat: { chats: Array.from({ length: 40 }, (_, index) => chat({ id: `chat-${index}`, kind: 'group', name: `Group ${index}` })) },
  })
  const bell = harness.container.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')!
  await until('the bell and count are laid out', () => bell?.getBoundingClientRect().width > 0)
  const badge = harness.container.querySelector<HTMLElement>('[data-testid="notification-count"]')!
  const header = bell.closest<HTMLElement>('[data-slot="pane-header"]')!
  const headerBox = header.getBoundingClientRect()
  const badgeBox = badge.getBoundingClientRect()
  expectWholeCount(badge)
  expect(bell.getAttribute('aria-pressed')).toBe('false')
  expect([bell.offsetWidth, bell.offsetHeight]).toEqual([44, 44])
  expectBellFace(bell)
  expect(badgeBox.left).toBeGreaterThanOrEqual(headerBox.left)
  expect(badgeBox.right).toBeLessThanOrEqual(headerBox.right)
  expect(badgeBox.top).toBeGreaterThanOrEqual(headerBox.top)
  expect(getComputedStyle(badge).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
  const original = harness.container.querySelector<HTMLElement>('[data-notification-original-list]')!
  const scroller = [...original.querySelectorAll<HTMLElement>('*')].find(node => node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY === 'auto')!
  expect(scroller).toBeDefined()
  scroller.scrollTop = 87
  const height = scroller.clientHeight
  await userEvent.click(bell)
  await until('the global notification list is visible', () => !!harness.container.querySelector('[data-testid="notification-list"]'))
  expect(harness.container.querySelector('[data-notification-original-list]')).toBe(original)
  for (const id of ['notification-back', 'notification-mark-all-read']) {
    const pill = harness.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    const face = getComputedStyle(pill, '::before')
    expect([pill.offsetHeight, face.top, face.bottom]).toEqual([44, '4px', '4px'])
    expect(face.boxShadow).toContain('inset')
  }
  // Both ways back: the list's own worded button, and the bell again.
  await userEvent.click(harness.container.querySelector<HTMLButtonElement>('[data-testid="notification-back"]')!)
  await until('the back button closes the list', () => bell.getAttribute('aria-pressed') === 'false' && !harness.container.querySelector('[data-testid="notification-list"]'))
  await userEvent.click(bell)
  await until('the list opens again', () => !!harness.container.querySelector('[data-testid="notification-list"]'))
  await userEvent.click(bell)
  await until('the original list has its viewport again', () => getComputedStyle(original).contentVisibility !== 'hidden')
  expect(scroller.clientHeight).toBe(height)
  expect(scroller.scrollTop).toBe(87)
})

it('Android Back leaves the phone\'s notification list, and not while a conversation covers it', async () => {
  state.mobile = true
  await page.viewport(360, 844)
  harness.container.style.cssText = 'width:360px;height:700px;display:flex'
  harness.container.setAttribute('data-phone-shell', '')
  let cover!: (hidden: boolean) => void
  function Shell() {
    const [hidden, setHidden] = useState(false)
    cover = setHidden
    return <><ChatListPanel mobile hidden={hidden} /><NeedsYouHost /></>
  }
  await renderWithAppProviders(harness, <Shell />, { chat: { chats: [chat({ id: 'c', kind: 'group', name: 'Group' })] } })
  const list = () => harness.container.querySelector('[data-testid="notification-list"]')
  const bell = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')!
  await until('the bell is up', () => !!bell())
  expect(await pressSystemBack(), 'nothing open on the root page: the app exits').toBe(false)
  await userEvent.click(bell())
  await until('the list is open', () => !!list())
  await act(async () => cover(true))
  expect(await pressSystemBack(), 'a conversation over the list: the key is its own').toBe(false)
  await act(async () => cover(false))
  await until('the list is back', () => !!list())
  expect(await pressSystemBack()).toBe(true)
  await until('the list closed', () => !list() && bell().getAttribute('aria-pressed') === 'false')
})

// textContent reads 「99+」 even when the chip draws 「9…」: a count is whole when nothing in it is cut.
function expectWholeCount(badge: HTMLElement) {
  expect(badge.textContent).toBe('99+')
  for (const node of [badge, ...badge.querySelectorAll<HTMLElement>('*')]) expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth)
}

function expectBellFace(bell: HTMLButtonElement) {
  const face = getComputedStyle(bell, '::before')
  expect([face.top, face.right, face.bottom, face.left]).toEqual(['4px', '4px', '4px', '4px'])
  expect(face.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
}

it('the desktop sidebar\'s foot keeps the bell badge inside the window', async () => {
  state.mobile = false
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px'
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost /></>)
  const badge = harness.container.querySelector<HTMLElement>('[data-testid="notification-count"]')!
  await until('the workspace badge is laid out', () => badge?.getBoundingClientRect().width > 0)
  expectWholeCount(badge)
  // Whether 「99+」 fits the 32px bell depends on the font (on a Mac it read 「9…」); the count must not
  // depend on what it sits on at all.
  badge.parentElement!.style.width = '12px'
  expectWholeCount(badge)
  badge.parentElement!.style.width = ''
  const box = badge.getBoundingClientRect()
  expect(box.left).toBeGreaterThanOrEqual(0)
  expect(box.top).toBeGreaterThanOrEqual(0)
  expect(box.right).toBeLessThanOrEqual(1000)
})

it('the desktop bell pops its list beside itself, a menu\'s way: a row acts and closes it, so do Esc, a click outside and the bell', async () => {
  state.mobile = false
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }} data-testid="sidebar-stand-in"><SidebarOneListFoot /></div><div data-testid="outside" style={{ marginLeft: 'auto', width: 200, height: 200 }} /><NeedsYouHost /></>)
  const bell = harness.container.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')!
  await until('the bell is laid out', () => bell?.getBoundingClientRect().width > 0)
  const popover = () => document.querySelector<HTMLElement>('[data-testid="notification-popover"]')
  const shown = () => !!popover() && !popover()!.hasAttribute('data-ending-style')
  await userEvent.click(bell)
  await until('the list pops up', () => shown() && popover()!.getBoundingClientRect().height > 0)
  // Beside the bell, its foot on the bell's row; the sidebar is not taken over.
  const box = popover()!.getBoundingClientRect(), at = bell.getBoundingClientRect()
  expect(box.left).toBeGreaterThanOrEqual(at.right)
  expect(Math.abs(box.bottom - at.bottom)).toBeLessThanOrEqual(8)
  expect(box.bottom).toBeLessThanOrEqual(800)
  expect(harness.container.querySelector('[data-testid="sidebar-stand-in"]')!.contains(popover())).toBe(false)
  // The rows in view mount with the list; the rest grow in while the page is idle (@@@growing-list), up to all 100.
  await until('the list grows to every task', () => popover()!.querySelectorAll('[data-session-line]').length === 100)
  await userEvent.click(popover()!.querySelectorAll<HTMLElement>('[data-session-line]')[1])
  expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'task-1', deviceId: 'host' })
  await until('opening a task closes the list', () => !shown())
  await userEvent.click(bell)
  await until('it opens again', () => shown())
  await userEvent.keyboard('{Escape}')
  await until('Esc closes it', () => !shown())
  await userEvent.click(bell)
  await until('and again', () => shown())
  // Outside: an element of the page's own, right of where the popover reaches (280 + 8 + 360).
  await userEvent.click(harness.container.querySelector<HTMLElement>('[data-testid="outside"]')!)
  await until('a click outside closes it', () => !shown())
  await userEvent.click(bell)
  await until('once more', () => shown())
  await userEvent.click(bell)
  await until('the bell closes it', () => !shown())
})

it('opens the existing requests destination from a group join row and reads only that row', async () => {
  state.mobile = false
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  const openRequests = vi.fn()
  const key = 'group-join-request:join-1'
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost onOpenContactRequests={openRequests} /></>)
  await act(async () => {
    setRequestNotifications('user-1', [{ key: 'group-join-request:join-1', at: Date.now(), title: 'Join requester', detail: 'Test group', outcome: null }])
  })
  const bell = page.getByTestId('notification-toggle')
  await userEvent.click(bell)
  await expect.element(page.getByRole('option', { name: /Join requester/ })).toBeVisible()
  expect(entryOf(key)?.read).toBe(false)
  await userEvent.click(page.getByRole('option', { name: /Join requester/ }))
  expect(openRequests).toHaveBeenCalledTimes(1)
  expect(openRequests).toHaveBeenCalledWith()
  expect(entryOf(key)?.read).toBe(true)
  // Only that row: another entry nobody opened stays unread (task-1 was opened above, and once read stays read).
  expect(entryOf('agent:host/task-2')?.read).toBe(false)
})


it('a request with one button shows its whole word, in the column of the other rows\u2019 accept', async () => {
  state.mobile = false
  await page.viewport(1000, 800)
  await i18n.changeLanguage('zh-CN')
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  const run = vi.fn()
  const sender = { id: 'sender-1', display_name: '杜衡', type: 'human' as const, avatar: null, gugu_number: 1 }
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost /></>, { requests: {
    friendRequests: [{ direction: 'received', request: { id: 'friend-1', sender_id: sender.id, receiver_id: 'user-1', sender, receiver: undefined, status: 'pending', message: null, created_at: '2026-12-24T01:00:00Z' } }],
    editionRequests: [{ id: 'one', createdAt: '2026-12-24T02:00:00Z', from: { id: 'from-1', name: '周宁' }, line: '邀请你加入', action: { label: '查看', run } }],
  } })
  await act(async () => {
    setRequestNotifications('user-1', [
      { key: 'friend-request:friend-1', at: Date.now() - 1000, title: '杜衡', detail: '想加你为联系人', outcome: null },
      { key: 'edition-request:one', at: Date.now(), title: '周宁', detail: '邀请你加入', outcome: null },
    ])
  })
  await userEvent.click(page.getByTestId('notification-toggle'))
  const view = page.getByRole('button', { name: '查看', exact: true })
  await expect.element(view).toBeVisible()
  const lone = view.element() as HTMLElement
  const paired = [...document.querySelectorAll<HTMLElement>('[data-testid="notification-accept"]')].find((button) => button !== lone)!
  expect(lone.scrollWidth).toBeLessThanOrEqual(lone.clientWidth)
  const a = lone.getBoundingClientRect(), b = paired.getBoundingClientRect()
  expect([a.left, a.width]).toEqual([b.left, b.width])
  await userEvent.click(view)
  expect(run).toHaveBeenCalledTimes(1)
})

function DesktopContactsRouteHarness() {
  const [tab, setTab] = useState<SidebarTab>('chats')
  const { toast } = useToast()
  const { t } = useTranslation('main')
  const { scanSeed, openScanRoute } = useQrScan(tab, setTab, toast, t)
  return <>
    <div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div>
    <NeedsYouHost onOpenContactRequests={() => openScanRoute({ nav: 'new_requests' })} />
    {tab === 'contacts'
      ? <div data-contacts-modal="">
        <button onClick={() => setTab('chats')}>Close contacts fixture</button>
        <ContactsPanel scanSeed={scanSeed} />
      </div>
      : <button onClick={() => setTab('contacts')}>Open contacts fixture</button>}
  </>
}

it('does not replay a notification request route when desktop Contacts is closed and reopened', async () => {
  state.mobile = false
  await page.viewport(1100, 800)
  harness.container.style.cssText = 'position:relative;width:1100px;height:700px;display:flex;align-items:flex-end'
  await renderWithAppProviders(harness, <DesktopContactsRouteHarness />, { contacts: {} })
  await act(async () => {
    setRequestNotifications('user-1', [{ key: 'group-join-request:join-reopen', at: Date.now(), title: 'Fresh join requester', detail: 'Test group', outcome: null }])
  })
  await userEvent.click(page.getByTestId('notification-toggle'))
  await userEvent.click(page.getByRole('option', { name: /Fresh join requester/ }))
  await expect.element(page.getByTestId('new-requests')).toBeVisible()
  await userEvent.click(page.getByRole('button', { name: 'Close contacts fixture' }))
  await userEvent.click(page.getByRole('button', { name: 'Open contacts fixture' }))
  await expect.element(page.getByTestId('contacts-new-friends-nav')).toBeVisible()
  await expect.element(page.getByTestId('new-requests')).not.toBeInTheDocument()
})

it('keeps the desktop notification panel and its first row in place when all entries become read', async () => {
  state.mobile = false
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost /></>)
  const key = 'fixture-read-all'
  await act(async () => {
    addEntry({ key, kind: 'event', at: Date.now(), title: 'Upload complete', detail: 'Report saved' })
  })
  await userEvent.click(page.getByTestId('notification-toggle'))
  const action = page.getByTestId('notification-mark-all-read')
  await expect.element(action).toBeVisible()
  const panel = document.querySelector<HTMLElement>('[data-testid="notification-popover"]')!
  const row = () => panel.querySelector<HTMLElement>(`[data-notification="${key}"]`)!
  await until('the newest entry is visible', () => !!row()?.offsetHeight)
  await Promise.all(panel.getAnimations().map(animation => animation.finished))
  const layout = () => [panel, row()].map(node => node.getBoundingClientRect().toJSON())
  const before = layout()
  await userEvent.click(action)
  await expect.element(action).not.toBeVisible()
  expect(entryOf(key)?.read).toBe(true)
  expect(layout()).toEqual(before)
})

it.each([
  ['a run', { kind: 'run', name: 'Check the key' }, 'Asks to run "Check the key" with your secrets'],
  ['a save', { kind: 'save' }, 'Asks to save a password for api.example.test'],
  ['a fill', { id: 'c' }, 'Asks to use your password for api.example.test'],
  ['a fill for an Agent on another machine', { id: 'c', deviceId: 'vault-computer' }, 'Asks to use your password for api.example.test'],
])('says on the session\'s own line what %s of a saved password asks, and adds no second one', async (_, asked, words) => {
  state.mobile = false
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  const request = { requestId: 'request-1', origin: 'https://api.example.test', agent: 'user:a', agentName: 'Agent', sessionId: 'task-0', deviceId: 'host', ...asked } as never
  const kind = (asked as { kind?: string }).kind
  const snapshot = { items: [], approvals: kind ? [] : [request], saves: kind === 'save' ? [request] : [], runs: kind === 'run' ? [request] : [] }
  window.passwordVaultBeta = { invoke: async () => ({ ok: true, snapshot }), subscribe: () => () => undefined }
  try {
    await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost /></>)
    await act(async () => { await passwordVault.refresh() })
    await userEvent.click(page.getByTestId('notification-toggle'))
    const line = () => document.querySelector<HTMLElement>('[data-notification="agent:host/task-0"]')
    await until('the line says what is asked', () => !!line()?.textContent?.includes(words))
    expect([...document.querySelectorAll('[data-notification]')].filter(row => row.textContent?.includes(words))).toHaveLength(1)
    expect(document.querySelector('[data-notification^="password:"]')).toBeNull()
    expect(document.querySelector('[data-notification="agent:host/task-1"]')?.textContent).not.toContain(words)
  } finally { delete window.passwordVaultBeta }
})
