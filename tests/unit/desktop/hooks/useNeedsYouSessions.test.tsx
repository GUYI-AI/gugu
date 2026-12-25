// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DevicesContextValue } from '../../../../apps/desktop/src/store/devicesContext'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { useNeedsYouSessions } from '../../../../apps/desktop/src/components/needsYou/useNeedsYouSessions'
import { DevicesContext } from '../../../../apps/desktop/src/store/devicesContext'
import {
  removeDeviceSessions,
  updateDeviceSessions,
} from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { createReactHarness, device, renderWithAppProviders } from '../../../support/testHarness'
import { platform } from '../../../support/capacitorPlatformTestDouble'

vi.mock('@/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('@/mobile/local-agent/usePhoneAgentDirectory', () => ({ usePhoneAgentDirectory: () => undefined }))

const hosts = ['test-live', 'test-cached', 'test-offline', 'test-failed', 'test-loading']
const devices: DevicesContextValue = {
  devices: hosts.map(id => device(id, [], id === 'test-offline' ? { is_online: false, status: 'offline' } : {})),
  loading: false, error: null,
  refresh: async () => {},
  rename: async () => {},
  remove: async () => {},
  listBoundAgents: async () => [],
}

function session(id: string, overrides: Partial<SessionpageSessionSummary> = {}): SessionpageSessionSummary {
  return {
    conversationId: id, projectId: 'project', title: id, harness: 'codex', runtime: 'acp',
    agentStatus: 'needs_user', status: { status: 'needs_user', detail: 'approval' },
    lastInteractedAt: '2026-11-01T10:00:00Z', supported: true,
    ...overrides,
  }
}

let harness: ReturnType<typeof createReactHarness>
let result: ReturnType<typeof useNeedsYouSessions>

function Probe() {
  result = useNeedsYouSessions()
  return null
}

beforeEach(() => { harness = createReactHarness() })
afterEach(() => {
  harness.cleanup()
  for (const id of [...hosts, 'test-here']) removeDeviceSessions(id)
  delete (platform.capabilities as { sessionHost?: boolean }).sessionHost
})

it('ignores cached, offline and failed host snapshots while still reporting an active read', async () => {
  updateDeviceSessions('test-live', {
    cached: false, loading: false,
    sessions: [
      session('resting', { status: { status: 'idle', detail: null } }),
      session('unread-error', { status: { status: 'error', detail: null }, unseen: true }),
      session('approval', { lastInteractedAt: '2026-11-02T10:00:00Z' }),
    ],
  })
  updateDeviceSessions('test-cached', { cached: true, loading: false, sessions: [session('cached')] })
  updateDeviceSessions('test-offline', { cached: false, loading: true, sessions: [session('offline')] })
  updateDeviceSessions('test-failed', { cached: false, loading: false, error: 'unreachable', sessions: [session('failed-host')] })
  updateDeviceSessions('test-loading', { cached: true, loading: true, sessions: [] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={devices}><Probe /></DevicesContext.Provider>)
  expect(result.rows.map(row => row.session.conversationId).sort()).toEqual(['approval', 'unread-error'])
  // The bell reads the journal of a host whose list was read live this time: not a cached copy, a failed read, or one still loading.
  expect(result.hosts.map(host => host.deviceId)).toEqual(['test-live'])

  await act(async () => updateDeviceSessions('test-loading', { cached: false, loading: false }))
  expect(result.hosts.map(host => host.deviceId).sort()).toEqual(['test-live', 'test-loading'])
  expect(result.rows.every(row => row.deviceId === 'test-live')).toBe(true)
})

it("reads this machine's own sessions from the directory (no second subscription), keeping them through a reconnect or an error", async () => {
  (platform.capabilities as { sessionHost?: boolean }).sessionHost = true
  const here: DevicesContextValue = { ...devices, devices: [device('test-here', [], { is_current_device: true })] }
  updateDeviceSessions('test-here', { cached: false, loading: false, sessions: [session('local-approval')] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={here}><Probe /></DevicesContext.Provider>)
  expect(result.rows.map(row => [row.session.conversationId, row.local])).toEqual([['local-approval', true]])
  // This machine's own host is this build: it keeps the bell's journal whatever its row says.
  expect(result.hosts.map(host => [host.deviceId, host.local, host.journal])).toEqual([['test-here', true, true]])

  await act(async () => updateDeviceSessions('test-here', { loading: true, error: 'host restarting' }))
  expect(result.rows.map(row => row.session.conversationId)).toEqual(['local-approval'])
  expect(result.error).toBe('host restarting')
})

it("lists a phone's host for the bell as any other host, marked as a phone so the bell reads it through the phone's own call", async () => {
  const withPhone: DevicesContextValue = { ...devices, devices: [device('test-phone', [], { capabilities: { ...device('test-phone', []).capabilities, host_kind: 'phone' } }), device('test-live', [])] }
  updateDeviceSessions('test-phone', { cached: false, loading: false, sessions: [session('phone-failure', { status: { status: 'error', detail: null }, unseen: true })] })
  updateDeviceSessions('test-live', { cached: false, loading: false, sessions: [] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={withPhone}><Probe /></DevicesContext.Provider>)
  expect(result.hosts.map(host => [host.deviceId, host.phoneHost])).toEqual([['test-phone', true], ['test-live', false]])
  removeDeviceSessions('test-phone')
})

it("marks a host's journal readable only when its device row says it keeps one (attention_events); a host from before has none", async () => {
  const mixed: DevicesContextValue = { ...devices, devices: [device('test-live', [], { capabilities: { ...device('test-live', []).capabilities, attention_events: 1 } }), device('test-cached', [])] }
  updateDeviceSessions('test-live', { cached: false, loading: false, sessions: [] })
  updateDeviceSessions('test-cached', { cached: false, loading: false, sessions: [session('old-host-wait')] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={mixed}><Probe /></DevicesContext.Provider>)
  expect(result.hosts.map(host => [host.deviceId, host.journal])).toEqual([['test-live', true], ['test-cached', false]])
})
