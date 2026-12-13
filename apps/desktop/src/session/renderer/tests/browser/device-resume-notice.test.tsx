import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, renderWithAppProviders, device } from '../../../../../../../tests/support/testHarness'
import { DevicesSection } from '@/components/settings/DevicesSection'
import { DevicesContext } from '@/store/devicesContext'
import { UI_EVENTS } from '@/lib/uiEvents'
import { updateDeviceSessions, removeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { act } from 'react'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'

const open = vi.hoisted(() => vi.fn())
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), followLink: open }))

const session = (conversationId: string, title: string, supported = true) => ({
  conversationId, title, supported, harness: 'codex', projectId: 'studio', projectName: 'Studio', agentStatus: null, lastInteractedAt: null,
})
const failure = (taskId: string, operation = 'update-resume') => ({ taskId, operation, message: 'host-only diagnostic' })
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); open.mockClear() })
afterEach(() => harness.cleanup())

async function show(failures: ReturnType<typeof failure>[], online = true) {
  const server = device('studio', [], {
    platform: 'linux', label: 'Studio', last_seen_at: new Date().toISOString(), is_online: online, status: online ? 'online' : 'offline',
    capabilities: { terminals: [], runtimes: ['codex'], host_kind: 'server', connect_via: 'ssh', app_version: '0.3.23-beta', os_name: 'Ubuntu 24.04 LTS', arch: 'x64', server_boot_failures: failures },
    session_digest: [session('a', 'Atlas'), session('b', 'Mira'), session('c', 'Echo'), session('d', 'Unavailable', false)],
  })
  const store = { devices: [server], loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] }
  await renderWithAppProviders(harness, <DevicesContext.Provider value={store}>
    <div className="gg-settings-detail w-full"><div className="gg-settings-body"><DevicesSection /></div></div>
  </DevicesContext.Provider>, { auth: { id: 'device-resume', nickname: 'Tester' }, contacts: {} })
  const summary = harness.container.querySelector<HTMLButtonElement>('[data-testid="settings-device-summary"]')!
  if (summary.getAttribute('aria-expanded') === 'false') await act(() => summary.click())
  return summary
}

const alerts = () => harness.container.querySelectorAll<HTMLElement>('[data-testid="settings-device-boot-failure"]')

it('groups boot failures into named session actions and clears attention on the next healthy report', async () => {
  const close = vi.fn()
  window.addEventListener(UI_EVENTS.closeSettings, close)
  try {
    const summary = await show([failure('a'), failure('b'), failure('a'), failure('d'), failure('missing'), failure('', 'status-sweep')])
    expect(alerts()).toHaveLength(1)
    expect(summary.querySelector('[data-state="attention"]')).not.toBeNull()
    const notice = alerts()[0]!
    expect(notice.textContent).not.toContain('host-only diagnostic')
    const buttons = [...notice.querySelectorAll('button')]
    expect(buttons).toHaveLength(2)
    expect(buttons[0]!.textContent).toContain('Atlas')
    expect(buttons[1]!.textContent).toContain('Mira')
    await act(() => buttons[1]!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'b', deviceId: 'studio' })
    expect(close).toHaveBeenCalledOnce()
    expect(alerts()).toHaveLength(1)
    const healthy = await show([])
    expect(alerts()).toHaveLength(0)
    expect(healthy.querySelector('[data-state="attention"]')).toBeNull()
  } finally { window.removeEventListener(UI_EVENTS.closeSettings, close) }
})

it('does not flag an offline host, a project, diagnostics, or a row that cannot open', async () => {
  const summary = await show([failure('a', 'project-open'), failure('', 'status-sweep'), failure('d'), failure('other-device')])
  expect(alerts()).toHaveLength(0)
  expect(summary.querySelector('[data-state="attention"]')).toBeNull()
  await show([failure('a')], false)
  expect(alerts()).toHaveLength(0)
})

it('groups related delivery steps on this host and removes disappeared sessions', async () => {
  const current = { cached: false, loading: false }
  updateDeviceSessions('other', { ...current, sessions: [{ ...session('a', 'Elsewhere'), runtime: 'acp' }] })
  try {
    await show([failure('a', 'deferred-drain'), failure('a', 'inbox-wake'), failure('b', 'status-recovery')])
    expect(alerts()).toHaveLength(1)
    const buttons = alerts()[0]!.querySelectorAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]!.textContent).toContain('Atlas')
    await act(() => updateDeviceSessions('studio', { ...current, sessions: [{ ...session('a', 'Renamed'), runtime: 'acp' }] }))
    expect(alerts()[0]!.textContent).toContain('Renamed')
    expect(alerts()[0]!.textContent).not.toContain('Mira')
    await act(() => updateDeviceSessions('studio', { ...current, sessions: [] }))
    expect(alerts()).toHaveLength(0)
  } finally {
    await act(() => { removeDeviceSessions('studio'); removeDeviceSessions('other') })
  }
})
