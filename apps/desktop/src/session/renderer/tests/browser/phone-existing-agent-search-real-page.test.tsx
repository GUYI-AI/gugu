import { act, useEffect, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { AgentWatchPage } from '@/mobile/agent-watch/AgentWatchPage'
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { APP_SHOW_SESSION_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { publishDirectoryDevices, updateDeviceSessions, removeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { chat, device, displayIdentity, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMobileWorkspaceCatalog'
import '@/i18n/registerMessagingCatalog'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// This is I-existing-task evidence. The full production page, sidebar scope,
// picker, portal and emitted destination stay real. Only the external directory,
// platform and MainLayout's outer event-consumer boundary are controlled.
// A room entry must not change the session controls. Only the standalone
// parent's own children populate its searchable sidebar.
// This does not prove MainLayout, a real host, or creation/first-message delivery.
vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
// Only the host-history transport result is controlled; keep the full page,
// sidebar scope and picker. Lost transport prevents native/model/window reads.
vi.mock('@/components/session-watch/useAgentWatchSession', async original => {
  const { emptyAgentWatchTimeline } = await import('@/components/session-watch/agent-watch-store')
  const timeline = emptyAgentWatchTimeline()
  return { ...await original<object>(), useAgentWatchSession: () => ({
    timeline, phase: 'ready', error: null, actionError: null, dismissActionError() {}, waitingForRecord: false, reload() {},
    loadOlder: async () => undefined, respond: async () => ({ ok: true }),
    respondingItemId: null, cancel() {}, cancelling: false, link: 'lost', errorCode: null,
  }) }
})
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))

const roomId = 'I-existing-room'
const machine = device('I-controlled-device', [], { is_online: true, status: 'online' })
const parent = {
  conversationId: 'I-parent', title: 'Parent', projectId: 'workspace', harness: 'codex',
  runtime: 'acp', supported: true, agentStatus: 'idle', agent: { userId: 'I-parent-agent' },
} as SessionpageSessionSummary
const roomTask = { ...parent, conversationId: 'I-room-task', title: 'Room task', bornInChatId: roomId, agent: { userId: 'I-room-agent' } }
const sessions: SessionpageSessionSummary[] = Array.from({ length: 35 }, (_, n) => ({
  conversationId: `I-session-${n}`, title: `Session ${n}`, projectId: 'workspace', harness: 'codex',
  runtime: 'acp', supported: true, agentStatus: 'idle', parentConversationId: parent.conversationId,
  agent: { userId: `I-agent-${n}` },
} as SessionpageSessionSummary))
const identities = Object.fromEntries([...sessions, parent, roomTask].map((session, n) => [session.agent!.userId, displayIdentity(session.agent!.userId, {
  type: 'agent', owner_user_id: 'I-owner', display_name: n < 2 ? '同名智能体' : `其它智能体 ${n}`, avatar: null,
})]))
const devices: DevicesContextValue = { devices: [machine], loading: false, error: null,
  refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] }
type Destination = { deviceId: string; session: SessionpageSessionSummary; innerSidebarEntry?: string }
async function openActualAgentPicker() {
  await page.getByTestId('phone-room-agents').click()
}
const destinations: Destination[] = []
let harness: ReturnType<typeof createReactHarness> | undefined

function ControlledOuterBoundary() {
  const [destination, setDestination] = useState<Destination | null>(null)
  useEffect(() => {
    const receive = (event: Event) => {
      const next = (event as CustomEvent<Destination>).detail
      destinations.push(next)
      setDestination(next)
    }
    window.addEventListener(APP_SHOW_SESSION_EVENT, receive)
    return () => window.removeEventListener(APP_SHOW_SESSION_EVENT, receive)
  }, [])
  return <AgentWatchPage active onExit={() => {}} openRequest={destination} />
}

let dispose: (() => void) | undefined
afterEach(() => {
  harness?.cleanup(); harness = undefined
  dispose?.()
  removeDeviceSessions(machine.device_id); publishDirectoryDevices([]); publishIdentityDirectory(null, null)
  publishChatSummaries([]); destinations.length = 0
  document.documentElement.removeAttribute('data-phone-shell')
  document.documentElement.removeAttribute('data-theme')
})

async function mountPage() {
  const theme = 'dark'
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  writeThemePreference(theme)
  document.documentElement.setAttribute('data-phone-shell', '')
  installIdentityDirectoryBridge(); publishIdentityDirectory(identities, null)
  const room = chat({ id: roomId, kind: 'group', name: '受控来源群' })
  const dm = chat({ id: 'I-parent-chat', kind: 'dm', peer_user_id: 'I-parent-agent', name: 'Parent' })
  publishChatSummaries([room, dm])
  dispose = installOwnedAgentEntry({ open: () => false, owns: () => true })
  publishDirectoryDevices([machine])
  updateDeviceSessions(machine.device_id, { projects: [], sessions: [roomTask, parent, ...sessions], cached: false, loading: false, error: null })
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><SessionUiTheme theme={theme}><DevicesContext.Provider value={devices}>
    <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" className="h-full flex flex-col" style={{ background: 'var(--ta-panel-bg)' }}><ControlledOuterBoundary /></PhoneViewportShell>
  </DevicesContext.Provider></SessionUiTheme></LocalizationProvider></ThemeProvider>,
  { auth: { id: 'I-owner' }, chat: { chats: [room, dm], identitiesById: identities } })
}

const header = () => harness!.container.querySelector<HTMLElement>('[data-testid="agent-watch-hero"]')
async function openSession(session: SessionpageSessionSummary, innerSidebarEntry?: string) {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, {
      detail: { deviceId: machine.device_id, session, innerSidebarEntry },
    }))
  })
  await until('the requested session is visible', () => header()?.textContent?.includes(session.title) === true)
}

it('a room entry keeps the same task header and controls as a direct entry', async () => {
  await mountPage()
  for (const entry of ['chat:' + roomId, undefined]) {
    await openSession(roomTask, entry)
    await until('session controls mounted', () => !!harness!.container.querySelector('[data-testid="phone-session-sidebar-controls"]'))
    expect(header()?.textContent).not.toContain('受控来源群')
    expect(harness!.container.querySelector('[data-anchor-chat], [data-testid="phone-room-agents"], [data-testid="phone-room-topics"]')).toBeNull()
    expect(harness!.container.querySelector('[contenteditable]')).not.toBeNull()
  }
})

async function showParent() {
  await openSession(parent)
  await until('the parent has its own child picker', () => !!harness?.container.querySelector('[data-anchor-kind="agent"][data-anchor-chat="I-parent-chat"]'))
}

it('searches the real parent sidebar and routes duplicate child names by ID', async () => {
  await mountPage()
  await showParent()
  await openActualAgentPicker()
  const panel = () => document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')!
  // The drawer's rows scroll under its title and its search, which stay.
  const list = () => panel().querySelector<HTMLElement>('.gg-phone-room-menu-list')!
  const search = () => panel().querySelector<HTMLElement>('.gg-menu-search')!
  const field = () => search().querySelector<HTMLInputElement>('input')!
  await until('real catalog rows in the actual sidebar', () => panel()?.querySelectorAll('[data-testid="phone-sidebar-agent"]').length === 35)
  expect(search().nextElementSibling).toBe(list())
  await waitForEntranceSettled(panel())
  const stands = search().getBoundingClientRect().top
  expect(field().placeholder).toBe('搜索')
  expect(header()?.textContent).toContain('Parent')
  expect(document.body.textContent).not.toMatch(/agentWatch\.|shell\./)
  list().scrollTop = 400
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  expect(list().scrollTop).toBeGreaterThan(0)
  expect(search().getBoundingClientRect().top).toBe(stands)
  await page.elementLocator(field()).fill('同名')
  await until('duplicate names remain distinct catalog entries', () => panel().querySelectorAll('[data-testid="phone-sidebar-agent"]').length === 2)
  expect(panel().querySelector('[data-session-id="I-session-0"]')).not.toBeNull()
  expect(panel().querySelector('[data-session-id="I-session-1"]')).not.toBeNull()
  await page.elementLocator(panel().querySelector<HTMLElement>('[data-session-id="I-session-1"]')!).click()
  await until('actual page consumes the emitted B destination', () => header()?.textContent?.includes('Session 1') === true)
  expect(destinations.at(-1)).toMatchObject({ deviceId: machine.device_id,
    session: { conversationId: 'I-session-1' }, innerSidebarEntry: 'session:I-parent' })
  await until('chosen row closes the actual panel', () => !document.querySelector('[data-testid="phone-room-controls-sheet"]'))
  expect(harness!.container.querySelector('[data-testid="phone-room-agents"]')).toBeNull()
  await showParent()
  await openActualAgentPicker()
  await until('the menu again', () => !!panel()?.querySelector('.gg-menu-search input'))
  expect(field().value).toBe('')
})
