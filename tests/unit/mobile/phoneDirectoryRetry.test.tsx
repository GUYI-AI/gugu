// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNeedsYouSessions } from '@/components/needsYou/useNeedsYouSessions'
import { AgentWatchPage } from '@/mobile/agent-watch/AgentWatchPage'
import { DevicesContext } from '@/store/devicesContext'
import { liveDeviceSessions, retainDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { createReactHarness, device, renderWithAppProviders } from '../../support/testHarness'

const host = vi.hoisted(() => ({ read: vi.fn(), refresh: vi.fn(), fetch: vi.fn() }))
vi.mock('@/platform', () => import('../../support/capacitorPlatformTestDouble'))
vi.mock('@/mobile/local-agent/nativeAgent', () => ({ nativeAgent: { hostState: host.read }, phoneAgentAvailable: () => true }))
vi.mock('@/lib/supabase', async (original) => ({ ...await original<typeof import('@/lib/supabase')>(), getCurrentAuthUserId: async () => 'user-1' }))
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({ ...await original<typeof import('@/components/session-watch/sessionpage-rpc')>(), fetchPhoneSessions: host.fetch }))
vi.mock('@renderer/lib/remote-sessions/session-list-cache', () => ({ readCachedSessionList: async () => null, writeCachedSessionList: vi.fn() }))
vi.mock('@/lib/cloudComputer', async original => ({ ...await original<typeof import('@/lib/cloudComputer')>(), useCloudComputer: () => null, cloudSnapshotOf: () => null }))
vi.mock('@/lib/notices', () => ({ notify: vi.fn() }))

// Projects preloads this lazy page at idle; neither journal retry opens the composer.
vi.mock('@/mobile/agent-watch/CreateSessionPage', () => ({ CreateSessionPage: () => null }))

const id = 'phone-abc-user-1'
const phone = device(id, [], { platform: 'android', is_current_device: true, is_online: true, capabilities: { host_kind: 'phone', terminals: [], runtimes: [] } })
const saved = { ownerId: 'user-1', deviceId: id, status: 'stopped', ready: false, taskTimeline: true,
  project: { id: 'local', name: 'Saved', path: '/local' },
  sessions: [{ sessionId: 'older', displayName: 'Old phone task', status: 'idle', agentUserId: 'test', chatId: 'test-chat' }] }

function Directory() {
  useNeedsYouSessions()
  return null
}

function Screen() {
  const [phones, setPhones] = useState([phone])
  return <DevicesContext.Provider value={{ devices: [], phones, loading: false, error: null,
    refresh: async () => { host.refresh(); setPhones([{ ...phone }]) },
    remove: vi.fn(), rename: vi.fn(), listBoundAgents: vi.fn(),
  }}><Directory /><AgentWatchPage active onExit={vi.fn()} /></DevicesContext.Provider>
}

let app: ReturnType<typeof createReactHarness>
async function showProjects() {
  app = createReactHarness()
  localStorage.setItem('gugu.phoneDevice.install', 'abc')
  await renderWithAppProviders(app, <Screen />, { contacts: { contacts: [] } })
}
const retry = () => app.container.querySelector<HTMLButtonElement>('[data-testid="machine-connection-empty"] button')

afterEach(() => {
  app.cleanup()
  retainDeviceSessions([])
  localStorage.removeItem('gugu.phoneDevice.install')
  vi.clearAllMocks()
})

it('retries a failed local journal read from Projects after turning off hosting, without contacting a remote host', async () => {
  host.read.mockRejectedValueOnce(new Error('temporarily busy')).mockResolvedValue(saved)
  await showProjects()
  expect(retry()).not.toBeNull()
  await act(async () => retry()!.click())
  expect(host.refresh).toHaveBeenCalledTimes(1)
  expect(host.fetch).not.toHaveBeenCalled()
  expect(host.read).toHaveBeenCalledTimes(2)
  expect(host.read).toHaveBeenLastCalledWith({ ownerId: 'user-1' })
  expect(liveDeviceSessions()[id]).toMatchObject({ cached: true, connected: false, error: null })
  expect(app.container.querySelector('[data-session-id="older"]')?.textContent).toContain('Old phone task')
  expect(retry()).toBeNull()
})

it('keeps Retry available when the next local read also fails', async () => {
  host.read.mockRejectedValueOnce(new Error('busy')).mockRejectedValue(new Error('still busy'))
  await showProjects()
  await act(async () => retry()!.click())
  expect(host.fetch).not.toHaveBeenCalled()
  expect(host.read).toHaveBeenCalledTimes(2)
  expect(liveDeviceSessions()[id]?.error).toBe('still busy')
  expect(retry()?.disabled).toBe(false)
})
