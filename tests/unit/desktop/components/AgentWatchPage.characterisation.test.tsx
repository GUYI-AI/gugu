// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clickElement, createReactHarness } from '../../../support/testHarness'
import { ToastContext } from '@/components/toastContext'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { CreateSessionPage } from '@/mobile/agent-watch/CreateSessionPage'

const fixtures = vi.hoisted(() => ({
  devices: [] as Device[],
  navigate: vi.fn<(update: () => void, direction: 'push' | 'pop' | 'replace') => void>(),
  skipTransition: vi.fn(),
  backLayer: vi.fn<(back: () => void, enabled: boolean) => void>(),
  focus: vi.fn(),
  requestAlert: vi.fn(),
  toast: vi.fn(),
  onCreated: null as ComponentProps<typeof CreateSessionPage>['onCreated'] | null,
}))
vi.mock('@/mobile/navigateMobile', () => ({ navigateMobile: fixtures.navigate, skipMobileTransition: fixtures.skipTransition }))
vi.mock('@/components/ui/sheetStack', () => ({ useBackLayer: fixtures.backLayer }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: fixtures.devices }) }))
vi.mock('@/mobile/agent-watch/useAgentWatchAlerts', () => ({
  requestAlertPermissionOnce: fixtures.requestAlert,
  useAgentWatchAlerts: vi.fn(),
  useAgentWatchFocus: fixtures.focus,
}))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...await original<typeof import('@/session/renderer/lib/remote-sessions/session-directory')>(),
  useLiveDeviceSessions: () => ({}),
}))
vi.mock('@/mobile/agent-watch/ProjectsPage', () => ({
  ProjectsPage: ({ reveal, onCreate }: { reveal?: { projectId?: string; sessionId?: string }; onCreate: () => void }) =>
    <button data-testid="projects" data-reveal={reveal?.projectId ?? reveal?.sessionId} onClick={onCreate}>New task</button>,
}))
vi.mock('@/components/session-watch/SessionTimelinePage', () => ({
  SessionTimelinePage: ({ session, initialAppKind, draft, onBack }: {
    session: SessionpageSessionSummary; initialAppKind?: string; draft?: { text: string }; onBack: () => void
  }) =>
    <button data-testid="timeline" data-session={session.conversationId} data-app={initialAppKind} data-draft={draft?.text} onClick={onBack}>
      Back
    </button>,
}))
vi.mock('@/mobile/agent-watch/CreateSessionPage', () => ({
  CreateSessionPage: ({ onCreated }: ComponentProps<typeof CreateSessionPage>) => {
    fixtures.onCreated = onCreated
    return <div data-testid="create-task" />
  },
}))
vi.mock('@/mobile/local-agent/PhoneAgentGrants', () => ({ PhoneAgentGrants: () => null }))
vi.mock('@/mobile/local-agent/PhoneAgentActions', () => ({ PhoneAgentActions: () => null }))

const { AgentWatchPage } = await import('@/mobile/agent-watch/AgentWatchPage')
const desktop: Device = {
  device_id: 'desktop', label: 'Desktop', hostname: 'desktop', platform: 'darwin', status: 'online',
  last_seen_at: '2026-01-01', is_online: true, capabilities: { terminals: [], runtimes: [] },
}
const phone: Device = {
  ...desktop, device_id: 'phone', label: 'Phone', platform: 'ios',
  capabilities: { terminals: [], runtimes: [], host_kind: 'phone' },
}
const session: SessionpageSessionSummary = {
  conversationId: 'session', projectId: 'project', title: 'Task', harness: 'codex', runtime: 'acp',
  supported: true, agentStatus: null, lastInteractedAt: null,
}

let harness: ReturnType<typeof createReactHarness>
const exit = vi.fn()
const routeChanged = vi.fn()
const openGroup = vi.fn()
const render = (overrides: Partial<ComponentProps<typeof AgentWatchPage>> = {}) => harness.render(
  <ToastContext.Provider value={{ toast: fixtures.toast }}>
    <AgentWatchPage active onExit={exit} onRouteChange={routeChanged} onOpenGroupChat={openGroup} {...overrides} />
  </ToastContext.Provider>,
)

function element(testId: string): HTMLElement {
  const node = harness.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  if (!node) throw new Error(`Missing ${testId}`)
  return node
}

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.devices = [desktop, phone]
  fixtures.onCreated = null
  fixtures.navigate.mockImplementation(update => update())
  harness = createReactHarness()
})
afterEach(() => harness.cleanup())

it('reveals an unsupported target in the projects list', async () => {
  await render()
  await render({ openRequest: { deviceId: desktop.device_id, session: { ...session, supported: false } } })
  expect(element('projects').dataset.reveal).toBe(session.conversationId)
  expect(fixtures.skipTransition).toHaveBeenCalledOnce()
  expect(routeChanged).toHaveBeenLastCalledWith('projects')
})

it('keeps an externally opened timeline when an earlier transition finishes late', async () => {
  const pending: Array<() => void> = []
  fixtures.navigate.mockImplementation(update => { pending.push(update) })
  await render()
  await clickElement(element('projects'))
  const openRequest = { deviceId: desktop.device_id, session, tabKind: 'sample.main', draft: { text: 'Draft' } }
  await render({ openRequest })
  expect(element('timeline').dataset).toMatchObject({ session: session.conversationId, app: 'sample.main', draft: 'Draft' })
  expect(fixtures.focus).toHaveBeenLastCalledWith({ deviceId: desktop.device_id, sessionId: session.conversationId })
  expect(pending).toHaveLength(1)
  await act(async () => { pending[0]() })
  expect(element('timeline').dataset.session).toBe(session.conversationId)
  await clickElement(element('timeline'))
  expect(exit).toHaveBeenCalledOnce()
})

it('restores the projects route after the timeline device disappears', async () => {
  await render()
  const openRequest = { deviceId: desktop.device_id, session }
  await render({ openRequest })
  expect(element('timeline').dataset.session).toBe(session.conversationId)
  fixtures.devices = [phone]
  await render({ openRequest })
  expect(element('projects')).toBeDefined()
  expect(routeChanged).toHaveBeenLastCalledWith('projects')
  expect(fixtures.focus).toHaveBeenLastCalledWith(null)
})

it('returns a newly created phone task to the group when approval is pending', async () => {
  await render()
  await clickElement(element('projects'))
  await vi.waitFor(() => expect(element('create-task')).toBeDefined())
  const created = fixtures.onCreated
  if (!created) throw new Error('Missing creation callback')
  await act(async () => created(phone, session, undefined, {
    conversationId: session.conversationId,
    projectId: session.projectId,
    title: session.title,
    birthGroup: { chatId: 'group', status: 'pending_approval' },
  }))
  expect(openGroup).toHaveBeenCalledExactlyOnceWith('group')
  expect(fixtures.toast).toHaveBeenCalledWith(expect.any(String), 'success')
  expect(routeChanged).toHaveBeenLastCalledWith('projects')
})
