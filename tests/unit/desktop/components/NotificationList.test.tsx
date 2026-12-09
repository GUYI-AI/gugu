// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation'
import { ICON_BODIES } from '@gugu/session-ui/icon-bodies'
import { GROW_CAP } from '@gugu/session-ui/react/growing-list'
import { NeedsYouHost } from '../../../../apps/desktop/src/components/needsYou/NeedsYouHost'
import { ChatListPanel } from '../../../../apps/desktop/src/components/ChatListPanel'
import { ChatBottomDock } from '../../../../apps/desktop/src/components/chat/ChatBottomDock'
import { LeftSidebar } from '@renderer/features/sidebar/left-sidebar'
import { ShellSidebarToggle } from '@renderer/lib/components/titlebar/shell-titlebar'
import { installShellSlots } from '../../../../apps/desktop/src/lib/shellSlots'
import { installShellIdentityBridge, publishShellIdentity } from '../../../../apps/desktop/src/lib/shellIdentity'
import { chat, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const state = vi.hoisted(() => ({ sessions: [] as SessionpageSessionSummary[], mobile: false, readError: null as Error | null }))
// Counts the conversation list's own renders: it reads the sidebar view once per render (ChatListPanel's body).
const listRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/sidebarChatsBridge', async original => {
  const real = await original<typeof import('@/lib/sidebarChatsBridge')>()
  return { ...real, useSidebarChatView: () => { listRenders.count++; return real.useSidebarChatView() } }
})
const followLink = vi.hoisted(() => vi.fn())
const markSeen = vi.hoisted(() => vi.fn(async (_id: string) => { if (state.readError) throw state.readError }))
vi.mock('@/lib/guguLinks', () => ({ followLink }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => state.mobile, readMobileShell: () => state.mobile }))
vi.mock('@/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [{ device_id: 'server', label: 'Server', capabilities: {}, is_online: true }] }) }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async original => ({ ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(), useLiveDeviceSessions: () => ({ server: { cached: false, error: null, sessions: state.sessions } }) }))
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({ ...await original<typeof import('@/components/session-watch/sessionpage-rpc')>(), machineRpc: () => ({ sessions: { markSessionSeen: markSeen } }) }))
vi.mock('@/lib/agentPresenceMobx', () => ({ observedAgentPresence: (id: string) => ({ presentation: presentAgentStatus({ reading: state.sessions.find(session => session.agent?.userId === id)?.status as never ?? null }) }) }))
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { start: () => {} } }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { start: () => {} } }))
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } })
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: vi.fn() }), useWorkspaceSlots: () => ({ currentView: 'home' }), isCurrentView: (current: string, view: string) => current === view }))
vi.mock('@renderer/lib/layout/layout-provider', async (importOriginal) => ({ ...await importOriginal<object>(), useWorkspaceLayoutContext: () => ({ isLeftOpen: true, toggleLeft: vi.fn() }), useLeftRailLayout: () => false, useSidebarProgressFollow: () => ({ current: null }), sidebarRailTextOpacity: () => 1 }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { projects: { projects: new Map(), ensureMounted: vi.fn() }, navigation: { currentViewId: 'home', viewParamsStore: {} } },
  sidebarStore: { joinedGroups: [], setRetiredAssistantId: () => {}, setAgentNameOnHoverEnabled: () => {} },
}))
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state')
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} }
})
vi.mock('@renderer/features/sidebar/session-keyboard-nav', () => ({ sessionKeyboardNav: { cursor: null, syncCursorFromPointer: () => {} } }))
vi.mock('@renderer/features/sidebar/sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => <span>Search</span> }))
vi.mock('@renderer/features/sidebar/sidebar-one-list', () => ({ SidebarOneList: () => <div data-original-list="">Original list</div> }))
vi.mock('@renderer/features/sidebar/sidebar-one-list-empty', () => ({ SidebarOneListEmpty: () => null }))
// The desktop bell is in the sidebar's head (#2548): the real head, with the row under it left out.
vi.mock('@renderer/features/sidebar/sidebar-one-list-chrome', async original => ({ ...await original<object>(), SidebarOneListTop: () => null }))
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: vi.fn() }))
vi.mock('@renderer/features/sidebar/inner-sidebar', async () => {
  const { observable } = await import('mobx')
  return { innerSidebarChat: observable.box(null, { deep: false }) }
})

let shell: ReturnType<typeof createReactHarness>
let workspace: ReturnType<typeof createReactHarness>
const observations = new Set<{ callback: IntersectionObserverCallback; targets: Set<Element> }>()
function sessionRow(id: string, status: 'error' | 'needs_user' = 'needs_user', unseen = true): SessionpageSessionSummary {
  return { conversationId: id, projectId: 'project', title: id, harness: 'codex', runtime: 'acp', agentStatus: status,
    status: { status, detail: status === 'needs_user' ? 'approval' : null }, agent: { userId: id }, supported: true, unseen, lastInteractedAt: null }
}
beforeEach(() => {
  vi.clearAllMocks(); state.mobile = false; state.readError = null
  // The notification centre lives on globalThis (one per window): each test is a new window.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('gugu.notification.centre')]; localStorage.clear()
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('gugu.notice.persistent')]
  state.sessions = [sessionRow('agent-a'), sessionRow('agent-b')]
  delete (window as unknown as Record<string, unknown>).__GUGU_SIDEBAR_NOTIFICATIONS_OPEN__
  installShellSlots(); observations.clear()
  vi.stubGlobal('IntersectionObserver', class {
    record: { callback: IntersectionObserverCallback; targets: Set<Element> }
    constructor(callback: IntersectionObserverCallback) { this.record = { callback, targets: new Set() }; observations.add(this.record) }
    observe(target: Element) { this.record.targets.add(target) }
    disconnect() { observations.delete(this.record) }
  })
  shell = createReactHarness(); workspace = createReactHarness()
  // jsdom has no layout: a notification row's line measures 0 px, so the growing list (@@@growing-list) would place its
  // window as if every row sat at the top. Give the lines a row's height, as on screen.
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true,
    get(this: HTMLElement) { return this.matches('[data-notification-scroll] [data-index]') ? 56 : height.get!.call(this) } })
  undoRowLayout = () => { Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height) }
  // jsdom has no idle callback either: idle periods are queued and come when a test lets the page go idle (idle()).
  idleQueue.clear()
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => { const id = ++idleIds; idleQueue.set(id, callback); return id })
  vi.stubGlobal('cancelIdleCallback', (id: number) => { idleQueue.delete(id) })
})
let undoRowLayout = () => {}
const idleQueue = new Map<number, IdleRequestCallback>()
let idleIds = 0
/** The page goes idle until nothing more is queued (each slice of a growing list queues the next). */
async function idle(maxPeriods = 200) {
  for (let i = 0; i < maxPeriods && idleQueue.size > 0; i++) {
    const due = [...idleQueue.values()]; idleQueue.clear()
    await act(async () => { for (const callback of due) callback({ didTimeout: false, timeRemaining: () => 50 }) })
  }
}
afterEach(() => { shell.cleanup(); workspace.cleanup(); vi.unstubAllGlobals(); undoRowLayout() })
async function mount(mobile = false, hidden = false) {
  state.mobile = mobile
  if (!mobile) await workspace.render(<><ShellSidebarToggle /><LeftSidebar /></>)
  await renderWithAppProviders(shell, <>{mobile && <ChatListPanel mobile hidden={hidden} />}<NeedsYouHost /></>, {
    shellTab: 'chats', chat: { chats: [chat({ id: 'group-a', kind: 'group' }), chat({ id: 'group-b', kind: 'group' })], rosterIds: { 'group-a': ['user-1', 'agent-a'], 'group-b': ['user-1', 'agent-b'] } },
  })
}
const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')
const list = () => document.querySelector<HTMLElement>('[data-testid="notification-list"]')
// The phone's bell is a toggle (aria-pressed); the desktop's opens a popover (aria-expanded).
const opened = () => toggle()?.getAttribute(state.mobile ? 'aria-pressed' : 'aria-expanded')
const rows = () => [...(list()?.querySelectorAll<HTMLElement>('[data-session-line]') ?? [])]
// Unread lines come first: a line is clicked by its session, not its place.
const row = (id: string) => rows().find(line => line.dataset.sessionLine === id)!
async function open() { expect(toggle(), 'the real list header owns a bell').not.toBeNull(); await act(async () => toggle()!.click()) }
async function see(id: string, ratio = 1) {
  const target = rows().find(row => row.dataset.sessionLine === id)!
  expect(target).toBeDefined()
  await act(async () => {
    for (const observation of [...observations]) if (observation.targets.has(target)) observation.callback([{
      target, time: performance.now(), isIntersecting: ratio > 0, intersectionRatio: ratio,
      boundingClientRect: target.getBoundingClientRect(), intersectionRect: new DOMRect(0, 0, 20, 20), rootBounds: new DOMRect(0, 0, 500, 500),
    }], {} as IntersectionObserver)
  })
}

it.each([false, true])('the actual list header toggles global notifications and back (phone=%s)', async mobile => {
  await mount(mobile)
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('2')
  // #2548: on the desktop head the bell is drawn like the collapse and 会话历史 buttons beside it; the phone's stays as it was.
  expect(toggle()?.dataset.tone).toBe(mobile ? undefined : 'strong')
  expect(list()).toBeNull()
  await open()
  expect(opened()).toBe('true')
  expect(rows().map(row => row.dataset.sessionLine)).toEqual(['agent-a', 'agent-b'])
  expect(document.querySelector('[data-testid="needs-you-sheet"]')).toBeNull()
  await act(async () => toggle()!.click())
  expect(opened()).toBe('false')
  expect(list()).toBeNull()
})
it('the desktop list pops over the sidebar, which stays as it was, and Esc closes it', async () => {
  await mount()
  const original = workspace.container.querySelector('[data-original-list]')
  expect(original, 'the one list is mounted').not.toBeNull()
  await open()
  expect(list()?.closest('[data-testid="notification-popover"]'), 'the list is in the popover').not.toBeNull()
  expect(workspace.container.contains(list())).toBe(false)
  expect(workspace.container.querySelector('[data-original-list]')).toBe(original)
  expect(workspace.container.querySelector('[style*="content-visibility"]'), 'nothing in the sidebar is hidden').toBeNull()
  await act(async () => { list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(opened()).toBe('false')
})
it('the old composer has no floating Needs you entrance', async () => {
  await renderWithAppProviders(shell, <><ChatBottomDock reserve={false}><textarea /></ChatBottomDock><NeedsYouHost /></>)
  expect(document.querySelector('[data-testid="needs-you-trigger"]')).toBeNull()
})
it.each([false, true])('opening the bell reads nothing; a read failure stays listed, unemphasized and uncounted; a wait counts until it is over; what is over stays as history (phone=%s)', async mobile => {
  const failure = { ...sessionRow('error-a', 'error'), lastInteractedAt: '2026-11-05T01:00:00.000Z' }
  const wait = { ...sessionRow('approval', 'needs_user', false), lastInteractedAt: '2026-11-05T00:00:00.000Z' }
  state.sessions = [failure, wait]
  const mark = (id: string) => { const line = row(id)!; return { badge: line.querySelector('.gg-list-row-trailing [data-shape="count"]')?.textContent ?? null, muted: !!line.querySelector('.gg-list-row-title .text-\\[var\\(--muted-fg\\)\\]'), status: !!line.querySelector('.av-status') } }
  await mount(mobile); await open()
  await see('error-a'); await see('approval')
  expect(markSeen, 'looking at the list is not reading the task').not.toHaveBeenCalled()
  expect(rows().map(line => line.querySelector('.gg-list-row-subtitle')?.textContent), 'the second line says why, not the name again').toEqual(['出错了', '等你批准'])
  // A wait needs you even when its task was already seen on the host: it is unread and counted until it is over.
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('2')
  expect(rows().map(line => line.dataset.emphasis)).toEqual(['true', 'true'])
  // The status mark in the avatar's corner says it needs you; there is no count beside it (owner 11-24).
  expect([mark('error-a'), mark('approval')], 'unread rows carry the status mark, not a count').toEqual([{ badge: null, muted: false, status: true }, { badge: null, muted: false, status: true }])
  // The host read bit lands (the task was opened); the person closes the bell and opens it again.
  state.sessions = [{ ...failure, unseen: false }, wait]
  await mount(mobile); await act(async () => toggle()!.click()); await open()
  expect(rows().map(line => line.dataset.sessionLine), 'a read failure is still a failure: it stays listed, below what is unread').toEqual(['approval', 'error-a'])
  expect(mark('error-a'), 'a read row is muted, with no badge and no status mark: its state stays in words').toEqual({ badge: null, muted: true, status: false })
  expect(mark('approval')).toEqual({ badge: null, muted: false, status: true })
  expect(row('error-a')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('出错了')
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  // Over (a new turn): it does not vanish; it stays as history with its outcome (owner 12-06).
  state.sessions = [{ ...failure, unseen: false, agentStatus: 'idle', status: { status: 'idle', detail: null } }, wait]
  await mount(mobile)
  expect(rows().map(line => line.dataset.sessionLine)).toEqual(['approval', 'error-a'])
  expect(row('error-a')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('已恢复')
})
it('mark all reads global unexpanded errors across groups and leaves pending actions', async () => {
  state.sessions = [sessionRow('agent-a', 'error'), sessionRow('agent-b', 'error'), sessionRow('approval', 'needs_user', false)]
  await mount(); await open()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  expect(markSeen.mock.calls.map(([id]) => id).sort()).toEqual(['agent-a', 'agent-b'])
})
it.each([false, true])('clicking an error acknowledges its host before opening the exact task (phone=%s)', async mobile => {
  state.sessions = [sessionRow('failed', 'error')]
  await mount(mobile); await open()
  await act(async () => rows()[0].click())
  expect(markSeen).toHaveBeenCalledExactlyOnceWith('failed')
  expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'failed', deviceId: 'server' })
  expect(opened(), 'the desktop popover closes as a menu does; the phone list stays').toBe(mobile ? 'true' : 'false')
  state.sessions = [sessionRow('failed', 'error', false)]
  await mount(mobile)
  if (!mobile) await open()
  expect(rows().map(row => row.dataset.sessionLine), 'a read failure stays listed').toEqual(['failed'])
  expect(document.querySelector('[data-testid="notification-count"]')).toBeNull()
})
it('failed reads retain their item and display the original error', async () => {
  state.sessions = [sessionRow('error-a', 'error')]; state.readError = new Error('host write failed')
  await mount(); await open()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  expect(list()?.querySelector('[role="alert"]')?.textContent).toContain('host write failed')
  expect(rows()).toHaveLength(1)
})
it('a hidden phone list does not mount notification rows or acknowledge errors', async () => {
  state.sessions = [sessionRow('error-a', 'error')]
  await mount(true); await open(); await mount(true, true)
  expect(list()).toBeNull(); expect(markSeen).not.toHaveBeenCalled()
})
it.each(['Enter', ' '])('keyboard %s opens the exact task without changing its pending permission', async key => {
  await mount(); await open()
  await act(async () => rows()[1].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'agent-b', deviceId: 'server' })
  expect(markSeen).not.toHaveBeenCalled()
})
it.each([false, true])('clicking a global item opens its exact host task (phone=%s)', async mobile => {
  await mount(mobile); await open()
  await act(async () => rows()[1].click())
  expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'agent-b', deviceId: 'server' })
})
// The assistant's own session is the assistant, not a task of its: its row opens the assistant's chat — the link the one decision
// routes (to the App, or, when the App is not usable here, as any chat; chat link tests in MainLayout.test.ts) — and reads it.
// Opened as a session it landed on the blank new-task page with its unread left on (verify-pass1 D10).
it.each([false, true])('clicking the assistant\'s own row opens its chat and reads it, not the task view (phone=%s)', async mobile => {
  installShellIdentityBridge()
  publishShellIdentity({ ownerId: 'user-1', ownerName: 'U', ownerAvatar: null, retiredAssistant: { id: 'agent-a', display_name: '咕咕', avatar: null }, retiredAssistantState: 'found', retiredAssistantChatId: 'assistant-dm' })
  try {
    await mount(mobile); await open()
    await act(async () => row('agent-a').click())
    expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: 'assistant-dm' })
    expect(markSeen.mock.calls.map(([id]) => id)).toEqual(['agent-a'])
    followLink.mockClear(); markSeen.mockClear()
    if (!mobile) await open()
    await act(async () => row('agent-b').click())
    expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'agent-b', deviceId: 'server' })
    expect(markSeen).not.toHaveBeenCalled()
    // Its chat not known yet: the session link, as before — nothing is guessed.
    followLink.mockClear()
    publishShellIdentity({ ownerId: 'user-1', ownerName: 'U', ownerAvatar: null, retiredAssistant: { id: 'agent-a', display_name: '咕咕', avatar: null }, retiredAssistantState: 'loading', retiredAssistantChatId: null })
    if (!mobile) await open()
    await act(async () => row('agent-a').click())
    expect(followLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'agent-a', deviceId: 'server' })
  } finally {
    publishShellIdentity({ ownerId: null, ownerName: null, ownerAvatar: null, retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null })
  }
})
it('phone and desktop show the same notifications for the same tasks: old read failures listed but uncounted, no ⚡, nothing above Messages', async () => {
  const at = (day: number) => new Date(Date.UTC(2026, 9, day)).toISOString()
  state.sessions = [
    ...Array.from({ length: 40 }, (_, i) => ({ ...sessionRow(`old-${i}`, 'error', false), lastInteractedAt: at(1 + (i % 28)) })),
    { ...sessionRow('older-failure', 'error'), lastInteractedAt: at(3) },
    { ...sessionRow('wait', 'needs_user'), lastInteractedAt: at(30) },
    { ...sessionRow('newer-failure', 'error'), lastInteractedAt: at(20) },
  ]
  const shown: Array<{ count: string | undefined; rows: string[]; listed: number }> = []
  for (const mobile of [false, true]) {
    await mount(mobile); await open()
    // The rows in view mount at once; the rest as the list grows while the page is idle (@@@growing-list).
    await idle()
    const zap = /\sd="([^"]+)"/.exec(ICON_BODIES.Zap)![1]
    expect([...document.querySelectorAll('[data-session-line] svg path, [data-chat-row] svg path')].filter(path => path.getAttribute('d') === zap), 'no ⚡ on any row').toHaveLength(0)
    // Tasks live in the notification list only; the Messages list has none of them.
    expect([...document.querySelectorAll('[data-session-line]')].every(row => row.closest('[data-testid="notification-list"]'))).toBe(true)
    shown.push({ count: document.querySelector('[data-testid="notification-count"]')?.textContent ?? undefined, rows: rows().filter(row => row.dataset.emphasis).map(row => row.dataset.sessionLine!), listed: rows().length })
    await act(async () => toggle()!.click())
    shell.cleanup(); workspace.cleanup(); shell = createReactHarness(); workspace = createReactHarness(); installShellSlots()
  }
  expect(shown[0]).toEqual({ count: '3', rows: ['wait', 'newer-failure', 'older-failure'], listed: 43 })
  expect(shown[1]).toEqual(shown[0])
})

// History keeps 7 days (lib/notification-center.ts): the answers are recent.
it.each([false, true])('an answered App install stays below the waits, muted, uncounted, saying its outcome and where (phone=%s)', async mobile => {
  const installed = { ...sessionRow('installer'), agentStatus: 'working', status: { status: 'working', detail: 'running' }, unseen: false,
    lastAnswered: { itemId: 'ask-1', kind: 'permission' as const, source: 'app-install' as const, optionId: 'allow',
      option: { optionId: 'allow', name: 'Install', kind: 'allow_once' }, resolvedBy: 'mobile', resolvedAt: Date.now() - 60 * 60_000 } }
  const declined = { ...installed, conversationId: 'decliner', agent: { userId: 'decliner' }, title: 'decliner',
    lastAnswered: { ...installed.lastAnswered, optionId: 'decline', option: { optionId: 'decline', name: 'Decline', kind: 'reject_once' }, resolvedBy: 'desktop', resolvedAt: Date.now() - 2 * 60 * 60_000 } }
  state.sessions = [installed, declined, sessionRow('approval')]
  await mount(mobile); await open()
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  expect(rows().map(row => row.dataset.sessionLine)).toEqual(['approval', 'installer', 'decliner'])
  expect(rows().map(row => row.querySelector('.gg-list-row-subtitle')?.textContent)).toEqual(['等你批准', '已在手机端同意', '已在桌面端拒绝'])
  expect(rows().slice(1).every(row => !!row.querySelector('.gg-list-row-title .text-\\[var\\(--muted-fg\\)\\]') && !row.querySelector('.gg-list-row-trailing [data-shape="count"]'))).toBe(true)
})

it('a wait whose answer is known only after its task moved on ends with the answer, not a bare handled', async () => {
  const waiting = sessionRow('approval')
  state.sessions = [waiting]
  await mount(); await open()
  expect(row('approval')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('等你批准')
  // The task runs on; its answer is not in the summary yet.
  const running = { ...waiting, agentStatus: 'working', status: { status: 'working', detail: 'running' }, unseen: false }
  state.sessions = [running]
  await mount()
  expect(row('approval')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('已处理')
  state.sessions = [{ ...running, lastAnswered: { itemId: 'ask-1', kind: 'permission' as const, optionId: 'allow',
    option: { optionId: 'allow', name: 'Allow', kind: 'allow_once' }, resolvedBy: 'desktop', resolvedAt: Date.now() } }]
  await mount()
  expect(row('approval')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('已在桌面端同意')
  expect(document.querySelector('[data-testid="notification-count"]')).toBeNull()
})

// The bell's opening and closing re-render the two slots that swap places, not the conversation list (it is the frame's
// biggest component on a busy account); its keyboard walk reads the bell when a key comes.
it('opening and closing the phone bell does not re-render the conversation list', async () => {
  await mount(true)
  const original = () => document.querySelector<HTMLElement>('[data-notification-original-list]')
  const before = listRenders.count
  expect(before, 'the list rendered').toBeGreaterThan(0)
  await open()
  expect(list(), 'the bell list took its place').not.toBeNull()
  expect(original()?.getAttribute('style'), 'the conversation list is hidden, kept mounted').toContain('content-visibility')
  await act(async () => toggle()!.click())
  expect(original()?.getAttribute('style') ?? '', 'and shown again').not.toContain('content-visibility')
  expect(listRenders.count - before, 'no render of the list itself').toBe(0)
})

// A long list mounts the rows around its visible part (@@@growing-list), not every task at once.
it.each([false, true])('a long notification list mounts only a window of its rows (phone=%s)', async mobile => {
  state.sessions = Array.from({ length: 1000 }, (_, i) => sessionRow(`agent-${i}`))
  await mount(mobile); await open()
  // The frame that opens the list mounts the rows in view (and a few around them), from the top.
  const first = rows()
  expect(first.length).toBeGreaterThan(0)
  expect(first.length, 'the opening frame mounts a window, not 1000 rows').toBeLessThan(40)
  expect(first[0]!.dataset.sessionLine, 'from the top').toBe('agent-0')
  // Then it grows a few rows at a time while the page is idle, never past GROW_CAP.
  await idle()
  expect(rows().length).toBeGreaterThan(first.length)
  expect(rows().length).toBeLessThanOrEqual(GROW_CAP)
})

it('opening a card row: a card with an action runs it; a card whose body is the thing to do goes back in front', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  state.sessions = []
  const acted = vi.fn()
  notify({ key: 'prompt-card', title: 'Sign in to the server', ongoing: true })
  notify({ key: 'action-card', title: 'Tour finished', ongoing: true, action: { label: 'Star on GitHub', onClick: acted } })
  persistentNotices.close('prompt-card')
  persistentNotices.close('action-card')
  try {
    await mount(); await open()
    const card = (key: string) => list()?.querySelector<HTMLElement>(`[data-notification="card:${key}"]`)
    await act(async () => card('action-card')!.click())
    expect(acted).toHaveBeenCalledOnce()
    expect(persistentNotices.read().find(notice => notice.key === 'action-card')).toMatchObject({ deferred: true })
    await mount(); await open()
    await act(async () => card('prompt-card')!.click())
    expect(persistentNotices.read().find(notice => notice.key === 'prompt-card')).toMatchObject({ deferred: false })
    expect(persistentNotices.read().filter(notice => !notice.deferred).at(-1)?.key, 'the card the deck shows').toBe('prompt-card')
  } finally {
    dismissNotice('prompt-card'); dismissNotice('action-card')
  }
})

it('a deck card closed with ✕ is in the bell as read and not counted; one put off with Later stays unread and counted', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  state.sessions = []
  notify({ key: 'closed-card', title: 'Test server update failed', tier: 'error', ongoing: true })
  notify({ key: 'later-card', title: 'Tour finished', ongoing: true, action: { label: 'Star on GitHub', onClick() {} } })
  persistentNotices.close('closed-card')
  persistentNotices.defer('later-card')
  try {
    await mount()
    expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
    await open()
    const card = (key: string) => list()?.querySelector<HTMLElement>(`[data-notification="card:${key}"]`)
    expect(card('closed-card')?.hasAttribute('data-read')).toBe(true)
    expect(card('later-card')?.hasAttribute('data-read')).toBe(false)
  } finally {
    dismissNotice('closed-card'); dismissNotice('later-card')
  }
})
