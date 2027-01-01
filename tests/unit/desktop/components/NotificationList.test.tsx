// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { AttentionEvent } from '@/session/shared/core/sessions/attentionEvents'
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
import { addEntry } from '../../../../apps/desktop/src/lib/notification-center'
import { chat, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

// `capabilities`: what the host's device row says; a host that keeps the bell's journal says `attention_events`.
const state = vi.hoisted(() => ({ sessions: [] as SessionpageSessionSummary[], mobile: false, readError: null as Error | null,
  capabilities: { attention_events: 1 } as Record<string, unknown>, phones: [] as { device_id: string; label: string; platform: string; capabilities: object; is_online: boolean }[] }))
// Counts the conversation list's own renders: it reads the sidebar view once per render (ChatListPanel's body).
const listRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/identityReadAdapter', async original => ({ ...await original<object>(), readOwnedDisplayIdentities: async () => [] }))
vi.mock('@/lib/sidebarChatsBridge', async original => {
  const real = await original<typeof import('@/lib/sidebarChatsBridge')>()
  return { ...real, useSidebarChatView: () => { listRenders.count++; return real.useSidebarChatView() } }
})
const followLink = vi.hoisted(() => vi.fn())
const invokePhone = vi.hoisted(() => vi.fn(async (..._call: unknown[]): Promise<unknown> => []))
vi.mock('@/mobile/local-agent/phoneHostRpc', async original => ({ ...await original<object>(), invokePhoneHost: invokePhone }))
const openWeb = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/open-web-link', async original => ({ ...await original<object>(), openExternalLinkInBrowser: openWeb }))
// The session's timeline as the bell's opened line follows it (useTimelineSession).
const asked = vi.hoisted(() => ({ settlements: {} as Record<string, unknown>, respond: vi.fn() }))
vi.mock('@/components/session-watch/use-timeline-session', async original => ({ ...await original<object>(),
  useTimelineSession: () => ({ timeline: { settlements: asked.settlements }, link: 'live', respondingItemId: null, respond: asked.respond }) }))
const decideInvitation = vi.hoisted(() => vi.fn())
vi.mock('@/lib/groupInvitations', async original => ({ ...await original<object>(), decideGroupInvitation: decideInvitation }))
const markSeen = vi.hoisted(() => vi.fn(async (_id: string) => { if (state.readError) throw state.readError }))
vi.mock('@/lib/guguLinks', () => ({ followLink }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => state.mobile, readMobileShell: () => state.mobile }))
vi.mock('@/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('@/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [{ device_id: 'server', label: 'Server', capabilities: state.capabilities, is_online: true }, ...state.phones] }) }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async original => ({ ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(), useLiveDeviceSessions: () => ({ server: { cached: false, error: null, sessions: state.sessions } }) }))
// The host's journal (activity/journal.ts `attention`): each failure or wait the listed sessions went into, once, in order.
const journal = vi.hoisted(() => ({ events: [] as AttentionEvent[], recorded: new Set<string>() }))
function record() {
  for (const session of state.sessions) {
    const status = session.status?.status
    if (status !== 'error' && status !== 'needs_user') continue
    const at = Date.parse(session.lastInteractedAt ?? '') || 0
    const occurrence = `${session.conversationId}/${status}/${at}`
    if (journal.recorded.has(occurrence)) continue
    journal.recorded.add(occurrence)
    journal.events.push({ event_id: occurrence, seq: journal.events.length + 1, at, session_id: session.conversationId, status,
      detail: session.status?.detail ?? null, unseen: status === 'needs_user' || session.unseen === true, title: session.title, agentUserId: session.agent?.userId ?? null })
  }
}
const attentionEvents = vi.hoisted(() => vi.fn(async (after: number | null) => {
  // A host from before the journal answers as its routes do: no such method.
  if (state.capabilities.attention_events !== 1) throw new Error("No handler registered for 'sessions.attentionEvents'")
  record()
  return { events: journal.events.filter(event => event.seq > (after ?? 0)), cursor: journal.events.length, more: false }
}))
vi.mock('@/components/session-watch/sessionpage-rpc', async original => {
  const real = await original<typeof import('@/components/session-watch/sessionpage-rpc')>()
  // A phone's line stays real (down to `invokePhoneHost`, faked above); every other machine answers from here.
  const machineRpc: typeof real.machineRpc = (deviceId, local, phoneHost) => phoneHost ? real.machineRpc(deviceId, local, phoneHost)
    : { sessions: { markSessionSeen: markSeen, attentionEvents } } as unknown as ReturnType<typeof real.machineRpc>
  return { ...real, machineRpc }
})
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
  vi.clearAllMocks(); state.mobile = false; state.readError = null; state.capabilities = { attention_events: 1 }
  asked.settlements = {}
  // The notification centre lives on globalThis (one per window): each test is a new window.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('gugu.notification.centre')]; localStorage.clear()
  // This bell already reads the host (from its first entry): what the host records from now on is new.
  journal.events = []; journal.recorded.clear()
  localStorage.setItem('gugu.notifications.v2:user-1', JSON.stringify({ entries: [], cursors: { server: 0 } }))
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
    shellTab: 'chats', chat: { chats: [chat({ id: 'group-a', kind: 'group' }), chat({ id: 'group-b', kind: 'group' })] },
  })
}
const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')
const list = () => document.querySelector<HTMLElement>('[data-testid="notification-list"]')
// The phone's bell is a toggle (aria-pressed); the desktop's opens a popover (aria-expanded).
const opened = () => toggle()?.getAttribute(state.mobile ? 'aria-pressed' : 'aria-expanded')
const rows = () => [...(list()?.querySelectorAll<HTMLElement>('[data-session-line]') ?? [])]
// A line is clicked by its session, not its place.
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
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60_000).toISOString()
it.each([false, true])('opening the bell reads nothing; a read failure stays listed, unemphasized and uncounted; a wait counts until it is over; what is over stays as it was (phone=%s)', async mobile => {
  const failure = { ...sessionRow('error-a', 'error'), lastInteractedAt: hoursAgo(1) }
  const wait = { ...sessionRow('approval', 'needs_user', false), lastInteractedAt: hoursAgo(2) }
  state.sessions = [failure, wait]
  const mark = (id: string) => { const line = row(id)!; return { badge: line.querySelector('.gg-list-row-trailing [data-shape="count"]')?.textContent ?? null, bold: line.hasAttribute('data-emphasis'), status: !!line.querySelector('.av-status') } }
  await mount(mobile); await open()
  await see('error-a'); await see('approval')
  expect(markSeen, 'looking at the list is not reading the task').not.toHaveBeenCalled()
  expect(rows().map(line => line.querySelector('.gg-list-row-subtitle')?.textContent), 'the second line says why, not the name again').toEqual(['出错了', '待批准'])
  // A wait needs you even when its task was already seen on the host: it is unread and counted until it is over.
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('2')
  expect(rows().map(line => line.hasAttribute('data-emphasis'))).toEqual([true, true])
  // The status mark in the avatar's corner says it needs you; there is no count beside it (owner 11-24).
  expect([mark('error-a'), mark('approval')], 'unread rows carry the status mark, not a count').toEqual([{ badge: null, bold: true, status: true }, { badge: null, bold: true, status: true }])
  // The host read bit lands (the task was opened); the person closes the bell and opens it again.
  state.sessions = [{ ...failure, unseen: false }, wait]
  await mount(mobile); await act(async () => toggle()!.click()); await open()
  expect(rows().map(line => line.dataset.sessionLine), 'a read failure is still a failure: it stays listed where it was, the newest first').toEqual(['error-a', 'approval'])
  expect(mark('error-a'), 'a read row is not bold, with no badge and no status mark: its state stays in words').toEqual({ badge: null, bold: false, status: false })
  expect(mark('approval')).toEqual({ badge: null, bold: true, status: true })
  expect(row('error-a')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('出错了')
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  // Over (a new turn): the notification is what happened then; it is not rewritten (shuxue 12-17: append-only).
  state.sessions = [{ ...failure, unseen: false, agentStatus: 'idle', status: { status: 'idle', detail: null }, lastInteractedAt: hoursAgo(0) }, wait]
  await mount(mobile)
  expect(rows().map(line => line.dataset.sessionLine)).toEqual(['error-a', 'approval'])
  expect(row('error-a')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('出错了')
})
it('says why a session failed when its host tells, and only that it failed when it does not', async () => {
  state.sessions = [sessionRow('lead', 'error')]
  journal.recorded.add('lead/error/0')
  const failed = (seq: number, hours: number, reason?: AttentionEvent['reason']): AttentionEvent => ({ event_id: `e${seq}`, seq, at: Date.parse(hoursAgo(hours)),
    session_id: 'lead', status: 'error', detail: null, unseen: true, title: 'lead', agentUserId: 'lead', reason })
  journal.events.push(failed(1, 2), failed(2, 1, 'fiveHourQuota'))
  await mount(); await open()
  expect(rows().map(line => line.querySelector('.gg-list-row-subtitle')?.textContent)).toEqual(['5 小时额度用完了', '出错了'])
})
// shuxue 12-17: "I mark them read and they keep coming back." Each failure is its own entry and a read one stays read; the
// list draws one agent's failures as one line (yangchichi 12-23), unread while any of them is.
it('a failure marked read stays read when the same agent fails again: one line that says twice, unread for the new one only', async () => {
  const first = { ...sessionRow('lead', 'error'), lastInteractedAt: hoursAgo(2) }
  state.sessions = [first]
  await mount(); await open()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  // The next message starts a turn that fails again.
  state.sessions = [{ ...first, lastInteractedAt: hoursAgo(1) }]
  await mount()
  const lines = [...(list()?.querySelectorAll<HTMLElement>('[data-session-line="lead"]') ?? [])]
  expect(lines.map(line => line.dataset.read ?? 'unread')).toEqual(['unread'])
  expect(lines[0]!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('出错了，2 次')
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
})
it('the host seeing a session reads only the failure it is still in, not the ones before', async () => {
  const failing = { ...sessionRow('lead', 'error'), lastInteractedAt: hoursAgo(2) }
  state.sessions = [failing]
  await mount()
  const second = hoursAgo(1)
  state.sessions = [{ ...failing, lastInteractedAt: second }]
  await mount()
  // Opened on the host: seen, still in the second failure.
  state.sessions = [{ ...failing, lastInteractedAt: second, unseen: false }]
  await mount(); await open()
  const lines = [...(list()?.querySelectorAll<HTMLElement>('[data-session-line="lead"]') ?? [])]
  expect(lines.map(line => line.dataset.read ?? 'unread'), 'one line, still unread for the first failure').toEqual(['unread'])
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent, 'the second one is read').toBe('1')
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
// A phone's session list is read only while something asks for it; its failures stay in the bell after that.
it.each(['mark all read', 'opening its line'])('%s tells a phone whose list is not read right now, from the failure itself, and not one that is offline', async how => {
  const phone = (device_id: string, is_online: boolean) => ({ device_id, label: device_id, platform: 'android', capabilities: { host_kind: 'phone' }, is_online })
  state.phones = [phone('phone-here', true), phone('phone-gone', false)]
  await mount()
  await act(async () => {
    // An hour apart: each has its own line, not one for failures at about the same time.
    for (const [hour, deviceId] of ['phone-gone', 'phone-here'].entries()) addEntry({ key: `agent:${deviceId}/e`, kind: 'agent', title: deviceId, detail: 'Error', tone: 'error', at: Date.now() - hour * 3_600_000, read: false,
      agent: { deviceId, sessionId: `task-on-${deviceId}` } })
    // An earlier failure of the same session: the host is told once.
    if (how === 'mark all read') addEntry({ key: 'agent:phone-here/earlier', kind: 'agent', title: 'phone-here', detail: 'Error', tone: 'error', at: Date.now() - 7_200_000, read: false,
      agent: { deviceId: 'phone-here', sessionId: 'task-on-phone-here' } })
  })
  await open()
  if (how === 'mark all read') await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  else for (const title of ['phone-gone', 'phone-here']) {
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(line => line.textContent?.includes(title))!.click())
    await open()
  }
  expect(invokePhone.mock.calls.filter(call => call[1] === 'sessions.markSessionSeen').map(call => [call[0], call[2]])).toEqual([['phone-here', ['task-on-phone-here']]])
  state.phones = []
})
it('failed reads retain their item and display the original error', async () => {
  state.sessions = [sessionRow('error-a', 'error')]; state.readError = new Error('host write failed')
  await mount(); await open()
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  expect(list()?.querySelector('[role="alert"]')?.textContent).toContain('host write failed')
  expect(rows()).toHaveLength(1)
})
// A host from before the bell's journal (its device row does not say `attention_events`) has no journal to read: the bell
// does not ask it, and says no failure for it.
it('does not read the journal of a host whose device row does not say it keeps one, and says no failure for it', async () => {
  state.capabilities = {}
  state.sessions = [sessionRow('old-host-wait')]
  await mount(); await open()
  expect(attentionEvents).not.toHaveBeenCalled()
  expect(list()?.querySelector('[role="alert"]')).toBeNull()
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
  const at = (day: number) => hoursAgo(40 - day)
  state.sessions = [
    // Never two failures at one moment (nor at the three below): failures at about the same time fold into one group line (bellGroups).
    ...Array.from({ length: 40 }, (_, i) => ({ ...sessionRow(`old-${i}`, 'error', false), lastInteractedAt: hoursAgo(40 - (1 + (i % 28)) + 0.25 + (i >= 28 ? 0.5 : 0)) })),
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

it('a wait is read once its task has moved on, and still says what it was', async () => {
  const waiting = { ...sessionRow('approval'), lastInteractedAt: hoursAgo(1) }
  state.sessions = [waiting]
  await mount(); await open()
  expect(row('approval')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('待批准')
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  // Answered (anywhere): the task runs on.
  state.sessions = [{ ...waiting, agentStatus: 'working', status: { status: 'working', detail: 'running' }, unseen: false, lastInteractedAt: hoursAgo(0) }]
  await mount()
  expect(row('approval')!.querySelector('.gg-list-row-subtitle')?.textContent).toBe('待批准')
  expect(document.querySelector('[data-testid="notification-count"]')).toBeNull()
})

it('the wait and the failure of a session that was archived or deleted are read: its host no longer lists it', async () => {
  const stays = sessionRow('stays')
  state.sessions = [sessionRow('waits'), sessionRow('failed', 'error'), stays]
  await mount(); await open()
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('3')
  state.sessions = [stays]
  await mount()
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  expect(rows().map(line => line.dataset.sessionLine).sort()).toEqual(['failed', 'stays', 'waits'])
})

it('a wait the host recorded after the list it gave last stays unread: that list does not know its session yet', async () => {
  journal.events = [{ event_id: 'new', seq: 1, at: Date.now(), session_id: 'new', status: 'needs_user', detail: 'approval', unseen: true, title: 'new', agentUserId: 'new' }]
  state.sessions = []
  await mount()
  await mount()
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
  state.sessions = [sessionRow('new')]
  journal.recorded.add('new/needs_user/0')
  await mount()
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('1')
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

// The bell is ordered by time alone, read and unread mixed: marking everything read moves no row (owner 12-17).
it.each([false, true])('mark all read keeps every row where it was, 60 rows of read and unread mixed (phone=%s)', async mobile => {
  // Relative to now: the bell keeps seven days, so a fixed date ages out of it.
  const base = Date.now() - 60 * 60_000
  // A failure already seen on its host is born read (the journal's unseen bit): every third one here.
  // Five minutes apart, so no two fall in one same-moment error group (bellGroups).
  state.sessions = Array.from({ length: 60 }, (_, i) => ({ ...sessionRow(`agent-${i}`, 'error', i % 3 !== 0), lastInteractedAt: new Date(base - i * 5 * 60_000).toISOString() }))
  await mount(mobile); await open(); await idle()
  const newestFirst = state.sessions.map(session => session.conversationId)
  expect(rows().map(row => row.dataset.sessionLine), 'the newest first, read rows among the unread').toEqual(newestFirst)
  expect(rows().map(row => row.hasAttribute('data-read')).slice(0, 4), 'read and unread mixed').toEqual([true, false, false, true])
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="notification-mark-all-read"]')!.click())
  await idle()
  expect(document.querySelector('[data-testid="notification-count"]')).toBeNull()
  expect(rows().map(row => row.dataset.sessionLine), 'no row moved').toEqual(newestFirst)
})

// shuxue 12-18 (plan A): agents failing at about the same time are one line; opening it lists them and reads them all.
it.each([false, true])('errors at the same moment are one line that opens in place and reads the group (phone=%s)', async mobile => {
  const failedAt = Date.now() - 60 * 60_000
  state.sessions = [
    ...['lead', 'writer', 'tester', 'builder'].map((id, i) => ({ ...sessionRow(id, 'error'), lastInteractedAt: new Date(failedAt - i * 10_000).toISOString() })),
    { ...sessionRow('approval'), lastInteractedAt: hoursAgo(3) },
  ]
  await mount(mobile); await open()
  const group = () => document.querySelector<HTMLElement>('[data-notification-group]')
  expect(group(), 'one line for the four failures').not.toBeNull()
  expect(rows().map(line => line.dataset.sessionLine), 'their own lines are folded away; the wait is not').toEqual(['approval'])
  expect(group()!.querySelector('.gg-list-row-subtitle')?.textContent).toContain('lead')
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent).toBe('5')
  await act(async () => group()!.click())
  expect(rows().map(line => line.dataset.sessionLine), 'open: the four under the group, newest first').toEqual(['lead', 'writer', 'tester', 'builder', 'approval'])
  expect(rows().slice(0, 4).every(line => line.dataset.groupMember === 'true')).toBe(true)
  expect(document.querySelector('[data-testid="notification-count"]')?.textContent, 'opening the group read it; the wait still counts').toBe('1')
  expect(markSeen.mock.calls.map(([id]) => id).sort(), 'and read them on their host').toEqual(['builder', 'lead', 'tester', 'writer'])
  await act(async () => group()!.click())
  expect(rows().map(line => line.dataset.sessionLine), 'closed again').toEqual(['approval'])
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
    const card = (key: string) => list()?.querySelector<HTMLElement>(`[data-notification^="card:${key}@"]`)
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

it('opening the row of a card whose action must be read first (`onCard`, a restart) puts the card back; it never runs the action', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  state.sessions = []
  const restarted = vi.fn()
  notify({ key: 'restart-card', title: 'Update ready', ongoing: true, action: { label: 'Restart now', onClick: restarted, onCard: true } })
  persistentNotices.defer('restart-card')
  try {
    await mount(); await open()
    await act(async () => list()!.querySelector<HTMLElement>('[data-notification^="card:restart-card@"]')!.click())
    expect(restarted).not.toHaveBeenCalled()
    expect(persistentNotices.read().find(notice => notice.key === 'restart-card')).toMatchObject({ deferred: false })
  } finally {
    dismissNotice('restart-card')
  }
})

it('the row of a remote machine card says which machine and what is wrong with it', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  state.sessions = []
  notify({ key: 'ssh-link:box', title: 'studio-linux', ongoing: true, bell: { name: 'studio-linux', what: 'Gugu is not running there' } })
  persistentNotices.defer('ssh-link:box')
  try {
    await mount(); await open()
    const line = list()!.querySelector<HTMLElement>('[data-notification^="card:ssh-link:box@"]')!
    expect(line.textContent).toContain('studio-linux')
    expect(line.textContent).toContain('Gugu is not running there')
    expect(line.querySelector('[data-gugu]'), 'it is the machine\'s line, not Gugu\'s').toBeNull()
  } finally {
    dismissNotice('ssh-link:box')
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
    const card = (key: string) => list()?.querySelector<HTMLElement>(`[data-notification^="card:${key}@"]`)
    expect(card('closed-card')?.hasAttribute('data-read')).toBe(true)
    expect(card('later-card')?.hasAttribute('data-read')).toBe(false)
  } finally {
    dismissNotice('closed-card'); dismissNotice('later-card')
  }
})

const permission = (itemId: string, source: 'harness-permission' | 'app-install' = 'harness-permission') => ({
  itemId, kind: 'permission', state: 'pending', origin: { source }, title: 'rm -rf build', tool: 'Bash', detail: 'rm -rf build',
  options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
})
const button = (id: string) => list()!.querySelector<HTMLButtonElement>(`[data-testid="notification-${id}"]`)

it.each([false, true])('a permission opens under its line and is answered there with one of two choices (phone=%s)', async mobile => {
  state.sessions = [sessionRow('agent-a')]
  asked.settlements = { p1: permission('p1') }
  asked.respond.mockImplementation(async (input: { optionId: string }) => ({ accepted: true, settlement: { ...permission('p1'), state: 'resolved', optionId: input.optionId } }))
  await mount(mobile); await open()
  expect(row('agent-a').getAttribute('aria-expanded')).toBe('false')
  await act(async () => row('agent-a').click())
  expect(row('agent-a').getAttribute('aria-expanded')).toBe('true')
  expect(list()!.querySelector('pre')?.textContent).toBe('rm -rf build')
  expect(followLink).not.toHaveBeenCalled()
  // Read by opening it; the wait's mark stays until it is answered.
  expect(row('agent-a').hasAttribute('data-read')).toBe(true)
  expect([button('allow_once'), button('reject_once'), button('allow_always')].map(Boolean)).toEqual([true, true, false])
  await act(async () => button('allow_once')!.click())
  expect(asked.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'p1', kind: 'permission', optionId: 'once' }))
  expect(button('allow_once')).toBeNull()
  expect(list()!.querySelector('[data-bell-done]')).not.toBeNull()
  expect(list()!.querySelector('pre')?.textContent).toBe('rm -rf build')
})

it('an ask of the host, not of the agent, is not answered from the bell: its line opens the session', async () => {
  state.sessions = [sessionRow('agent-a')]
  asked.settlements = { p1: permission('p1', 'app-install') }
  await mount(); await open()
  expect(row('agent-a').hasAttribute('aria-expanded')).toBe(false)
  await act(async () => row('agent-a').click())
  expect(followLink).toHaveBeenCalledOnce()
})

it('a request is answered on its line, which stays open; once decided it says so in place of the buttons', async () => {
  const { setRequestNotifications } = await import('../../../../apps/desktop/src/lib/notification-center')
  state.sessions = []
  const acceptRequest = vi.fn(async () => ({ kind: 'group' as const, chatId: 'new-chat', name: 'Room', created: true }))
  const refreshRequests = vi.fn(async () => {})
  const toast = vi.fn()
  decideInvitation.mockRejectedValue(new Error('member_limit_reached'))
  const sender = { id: 'ann', type: 'human' as const, display_name: 'Ann', avatar: null }
  await renderWithAppProviders(shell, <NeedsYouHost />, { contacts: { refreshRequests }, requests: {
    acceptRequest,
    friendRequests: [{ direction: 'received', request: { id: 'r1', sender_id: 'ann', receiver_id: 'user-1', sender, message: null, status: 'pending', created_at: new Date().toISOString() } }],
    groupInvitations: [{ id: 'i1', chat_id: 'g1', group_name: 'Room', inviter_user_id: 'bo', inviter_type: 'human', inviter_name: 'Bo', inviter_owner_name: '', invitee_user_id: 'user-1', invitee_name: 'Me', invitee_type: 'human', decision_user_id: 'user-1', owner_will_join: false, message: '', status: 'pending', created_at: new Date().toISOString() }],
  }, toast })
  state.mobile = false
  await workspace.render(<><ShellSidebarToggle /><LeftSidebar /></>)
  const requests = [
    { key: 'friend-request:r1', at: Date.now(), title: 'Ann', detail: 'Friend request', from: { id: 'ann', isAgent: false }, outcome: null },
    { key: 'group-invitation:i1', at: Date.now() - 1000, title: 'Bo', detail: 'Invites you', from: { id: 'bo', isAgent: false }, outcome: null },
  ]
  await act(async () => setRequestNotifications('user-1', requests))
  await open()
  const line = (key: string) => list()!.querySelector<HTMLElement>(`[data-notification="${key}"]`)!
  await act(async () => line('friend-request:r1').querySelector<HTMLButtonElement>('[data-testid="notification-accept"]')!.click())
  expect(acceptRequest).toHaveBeenCalledExactlyOnceWith('r1')
  expect(list(), 'the list stays').not.toBeNull()
  expect(followLink).not.toHaveBeenCalled()

  await act(async () => line('group-invitation:i1').querySelector<HTMLButtonElement>('[data-testid="notification-reject"]')!.click())
  expect(decideInvitation).toHaveBeenCalledExactlyOnceWith('i1', false)
  expect(toast).toHaveBeenCalledOnce()
  expect(line('group-invitation:i1').querySelector<HTMLButtonElement>('[data-testid="notification-reject"]')!.disabled).toBe(false)

  await act(async () => setRequestNotifications('user-1', [{ ...requests[0]!, outcome: 'Added' }, requests[1]!]))
  expect(line('friend-request:r1').querySelector('[data-testid="notification-accept"]')).toBeNull()
  expect(line('friend-request:r1').querySelector('[data-bell-done]')?.textContent).toBe('Added')
})

it('a request of the organization has no answer on its line: the line opens its organization page', async () => {
  const { setOrganizationRequestNotifications } = await import('../../../../apps/desktop/src/lib/notification-center')
  const { UI_EVENTS } = await import('../../../../apps/desktop/src/lib/uiEvents')
  state.sessions = []
  const asked: unknown[] = []
  const listen = (event: Event) => asked.push((event as CustomEvent).detail)
  window.addEventListener(UI_EVENTS.openOrganization, listen)
  const contacts = vi.fn()
  try {
    await renderWithAppProviders(shell, <NeedsYouHost onOpenContactRequests={contacts} />)
    state.mobile = false
    await workspace.render(<><ShellSidebarToggle /><LeftSidebar /></>)
    await act(async () => setOrganizationRequestNotifications('user-1', [{ key: 'organization-request:a1', at: Date.now(), title: 'Ann',
      detail: 'Asks for credits', from: { id: 'ann', isAgent: false }, outcome: null, section: 'approvals' }]))
    await open()
    const line = list()!.querySelector<HTMLElement>('[data-notification="organization-request:a1"]')!
    expect(line.querySelector('[data-testid="notification-accept"]')).toBeNull()
    await act(async () => line.click())
    expect(asked).toEqual([{ section: 'approvals' }])
    expect(contacts).not.toHaveBeenCalled()
    expect(list(), 'the list closes over the page it opened').toBeNull()
  } finally { window.removeEventListener(UI_EVENTS.openOrganization, listen) }
})

it('a request line names who asks as I call them', async () => {
  const { setRequestNotifications } = await import('../../../../apps/desktop/src/lib/notification-center')
  state.sessions = []
  await renderWithAppProviders(shell, <NeedsYouHost />, { contacts: { contacts: [{ id: 'ann', display_name: 'Ann', avatar: null, alias: 'Annie from school' }] } as never })
  state.mobile = false
  await workspace.render(<><ShellSidebarToggle /><LeftSidebar /></>)
  await act(async () => setRequestNotifications('user-1', [{ key: 'group-invitation:i1', at: Date.now(), title: 'Ann', detail: 'Invites you', from: { id: 'ann', isAgent: false }, outcome: null }]))
  await open()
  const line = list()!.querySelector('[data-notification="group-invitation:i1"]')!
  expect(line.querySelector('.gg-list-row-title')?.textContent).toBe('Annie from school')
})

it('a program update is started from its line, which says where it got to', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  const { agentOperationNoticeKey } = await import('@renderer/lib/stores/use-agent-installation-statuses')
  state.sessions = []
  const key = agentOperationNoticeKey('codex')
  const update = vi.fn(() => { notify({ key, ongoing: true, waiting: true, title: 'Updating', bell: { name: 'Codex', what: 'Updating to 2' } }) })
  notify({ key, ongoing: true, title: 'Codex 2 is out', action: { label: 'Update', onClick: update }, bell: { name: 'Codex', what: 'New version 2' } })
  persistentNotices.close(key)
  try {
    await mount(); await open()
    await act(async () => button('update')!.click())
    expect(update).toHaveBeenCalledOnce()
    expect(button('update')).toBeNull()
    const said = () => list()!.querySelector('[data-bell-done]')?.textContent
    const updating = said()
    expect(updating).toBeTruthy()
    await act(async () => dismissNotice(key))
    expect(said()).toBeTruthy()
    expect(said()).not.toBe(updating)
  } finally {
    dismissNotice(key)
  }
})

it('a card that is gone (as after a restart) still opens its web page from its row', async () => {
  const { notify, dismissNotice, persistentNotices } = await import('../../../../apps/desktop/src/lib/notices')
  state.sessions = []
  notify({ key: 'link-card', title: 'If you like Gugu', ongoing: true, link: 'https://example.test/repo', action: { label: 'Star on GitHub', onClick() {} } })
  persistentNotices.defer('link-card')
  dismissNotice('link-card')
  await mount(); await open()
  await act(async () => list()!.querySelector<HTMLElement>('[data-notification^="card:link-card@"]')!.click())
  expect(openWeb).toHaveBeenCalledWith('https://example.test/repo')
})
