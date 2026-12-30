/** @@@bell-alert-inset — a host the list could not read says so at the list's own inset, the column its title and rows start in. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { NeedsYouHost } from '@/components/needsYou/NeedsYouHost'
import { SidebarOneListFoot } from '@renderer/features/sidebar/sidebar-one-list-chrome'
import { installShellSlots } from '@/lib/shellSlots'
import { i18n } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('@/hooks/useAgentDisplayStatus', async original => ({ ...await original<object>(), useAgentDisplayStatuses: () => ({}) }))
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } })
vi.mock('@renderer/lib/layout/layout-provider', () => ({ SIDEBAR_RAIL_PX: 68, sidebarRailTextOpacity: () => 1, useSidebarProgressFollow: () => ({ current: null }), useLeftRailLayout: () => false, useWorkspaceLayoutContext: () => ({ isLeftOpen: true, toggleLeft: vi.fn() }) }))
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: () => {} }), useWorkspaceSlots: () => ({ currentView: 'home' }), isCurrentView: (current: string, view: string) => current === view }))
vi.mock('@renderer/features/sidebar/sidebar-search-trigger', () => ({ SidebarSearchTrigger: () => null }))
// The host's list read failed; the message is the one the report shows.
const session = { conversationId: 'task-1', title: 'Sleep 600 shell command', status: { status: 'error', detail: null }, agentStatus: 'error', unseen: true, lastInteractedAt: new Date().toISOString() }
vi.mock('@/components/needsYou/useNeedsYouSessions', () => ({
  markNeedsYouSessionSeen: vi.fn(async () => {}),
  useNeedsYouSessions: () => ({ error: 'Mac mini: the session list could not be read', hosts: [{ deviceId: 'host', machine: 'Host', local: false, phoneHost: false, journal: true, sessions: [session] }],
    rows: [{ deviceId: 'host', machine: 'Host', local: false, phoneHost: false, session }] }),
}))
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({ ...await original<typeof import('@/components/session-watch/sessionpage-rpc')>(), machineRpc: () => ({ sessions: {
  attentionEvents: async () => ({ cursor: 1, more: false, events: [{ event_id: 'e1', seq: 1, at: Date.now(), session_id: 'task-1', status: 'error', detail: null, unseen: true, title: session.title, agentUserId: null }] }),
} }) }))
localStorage.setItem('gugu.notifications.v2:user-1', JSON.stringify({ entries: [], cursors: { host: 0 } }))

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => { await i18n.changeLanguage('en-US'); installShellSlots(); harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

it('the desktop list says a failed read in its title\'s column', async () => {
  await page.viewport(1000, 800)
  harness.container.style.cssText = 'position:relative;width:1000px;height:700px;display:flex;align-items:flex-end'
  await renderWithAppProviders(harness, <><div className="gugu-skin" style={{ width: 280 }}><SidebarOneListFoot /></div><NeedsYouHost /></>)
  const bell = harness.container.querySelector<HTMLButtonElement>('[data-testid="notification-toggle"]')!
  await until('the bell is laid out', () => bell?.getBoundingClientRect().width > 0)
  await userEvent.click(bell)
  const popover = () => document.querySelector<HTMLElement>('[data-testid="notification-popover"]')
  await until('the list pops up with its alert', () => !!popover()?.querySelector('[role="alert"]') && popover()!.getBoundingClientRect().height > 0)
  const title = popover()!.querySelector('h2')!.getBoundingClientRect()
  const alert = popover()!.querySelector('[role="alert"]')!
  const range = document.createRange(); range.selectNodeContents(alert)
  expect(range.getBoundingClientRect().left).toBeCloseTo(title.left, 0)
  expect(popover()!.getBoundingClientRect().right - alert.getBoundingClientRect().right).toBeCloseTo(title.left - popover()!.getBoundingClientRect().left, 0)
})
