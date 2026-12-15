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
      session('handled', {
        status: { status: 'idle', detail: null },
        lastAnswered: {
          itemId: 'ask', kind: 'permission', optionId: 'allow', option: null,
          resolvedBy: 'reader', resolvedAt: Date.UTC(2026, 10, 3),
        },
      }),
      session('unread-error', { status: { status: 'error', detail: null }, unseen: true }),
      session('approval', { lastInteractedAt: '2026-11-02T10:00:00Z' }),
    ],
  })
  updateDeviceSessions('test-cached', { cached: true, loading: false, sessions: [session('cached')] })
  updateDeviceSessions('test-offline', { cached: false, loading: true, sessions: [session('offline')] })
  updateDeviceSessions('test-failed', { cached: false, loading: false, error: 'unreachable', sessions: [session('failed-host')] })
  updateDeviceSessions('test-loading', { cached: true, loading: true, sessions: [] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={devices}><Probe /></DevicesContext.Provider>)
  expect(result.rows.map(row => row.session.conversationId).sort()).toEqual(['approval', 'handled', 'unread-error'])
  expect(result.rows.find(row => row.session.conversationId === 'handled')?.handled?.itemId).toBe('ask')
  // Only a list read live this time can say a session is over: not a cached copy, a failed read, or one still loading.
  expect([...result.fresh]).toEqual(['test-live'])

  await act(async () => updateDeviceSessions('test-loading', { cached: false, loading: false }))
  expect([...result.fresh].sort()).toEqual(['test-live', 'test-loading'])
  expect(result.rows.every(row => row.deviceId === 'test-live')).toBe(true)
})

it("reads this machine's own sessions from the directory (no second subscription), keeping them through a reconnect or an error", async () => {
  (platform.capabilities as { sessionHost?: boolean }).sessionHost = true
  const here: DevicesContextValue = { ...devices, devices: [device('test-here', [], { is_current_device: true })] }
  updateDeviceSessions('test-here', { cached: false, loading: false, sessions: [session('local-approval')] })

  await renderWithAppProviders(harness, <DevicesContext.Provider value={here}><Probe /></DevicesContext.Provider>)
  expect(result.rows.map(row => [row.session.conversationId, row.local])).toEqual([['local-approval', true]])
  expect([...result.fresh]).toEqual(['test-here'])

  await act(async () => updateDeviceSessions('test-here', { loading: true, error: 'host restarting' }))
  expect(result.rows.map(row => row.session.conversationId)).toEqual(['local-approval'])
  expect(result.error).toBe('host restarting')
})
