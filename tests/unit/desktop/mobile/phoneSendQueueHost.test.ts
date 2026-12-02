// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionInput } from '@/lib/sessionInput'
import { watchPhoneSessionSendQueues } from '@/components/session-watch/phone-send-queue-host'
import type { startPhoneSendQueueObserver } from '@/components/session-watch/phone-send-queue-observer'

const fixture = vi.hoisted(() => ({
  devices: [] as { device_id: string; is_online: boolean; capabilities: { host_kind: string; host_runtime_capability?: number; runtimes?: string[] } }[],
  directory: {} as Record<string, { cached: boolean; connected: boolean; sessions: { conversationId: string; status: string; runtime: string }[] }>,
  rows: [] as SessionInput[],
  subscribeDirectory: vi.fn<(listener: () => void) => () => void>(() => () => {}),
  start: vi.fn<typeof startPhoneSendQueueObserver>(() => () => {}),
}))
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({
  state: () => ({ rows: fixture.rows, valid: () => true, accountId: 'owner' }),
  subscribeSessionInputs: () => () => {},
}))
vi.mock('@/store/devicesCache', () => ({ devicesModel: { subscribe: () => () => {} } }))
vi.mock('@/session/renderer/lib/remote-sessions/session-directory', () => ({
  directoryDevices: () => fixture.devices,
  liveDeviceSessions: () => fixture.directory,
  subscribeDeviceSessions: fixture.subscribeDirectory,
  requestPhoneSessionDirectory: () => () => {},
}))
vi.mock('@/mobile/local-agent/phoneTimelineClient', () => ({ phoneTimelineClient: {} }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({}))
vi.mock('@/components/session-watch/phone-send-queue-observer', () => ({ startPhoneSendQueueObserver: fixture.start }))

const input = (deviceId: string): SessionInput => ({
  id: 'input', accountId: 'owner', deviceId, sessionId: 'held', text: 'queued', createdAt: 0, sendQueue: { order: 0 },
})
afterEach(() => {
  fixture.devices = []; fixture.directory = {}; fixture.rows = []; vi.clearAllMocks()
})

it('admits a phone only with an available agent host and live directory, and respects phone-only custody', () => {
  fixture.devices = [
    { device_id: 'desktop', is_online: true, capabilities: { host_kind: 'desktop' } },
    { device_id: 'phone', is_online: true, capabilities: { host_kind: 'phone', host_runtime_capability: 1, runtimes: ['acp'] } },
    { device_id: 'offline', is_online: false, capabilities: { host_kind: 'desktop' } },
  ]
  watchPhoneSessionSendQueues('owner')
  const regular = fixture.start.mock.lastCall![1].available
  watchPhoneSessionSendQueues('owner', { phoneHostsOnly: true })
  const phoneOnly = fixture.start.mock.lastCall![1].available
  expect(regular(input('desktop'))).toBe(true)
  expect(phoneOnly(input('desktop'))).toBe(false)
  expect(regular(input('offline'))).toBe(false)
  expect(phoneOnly(input('phone'))).toBe(false)
  fixture.directory.phone = { cached: true, connected: true, sessions: [] }
  expect(phoneOnly(input('phone'))).toBe(false)
  fixture.directory.phone.cached = false
  expect(phoneOnly(input('phone'))).toBe(true)
})

it('wakes custody only when a held session’s directory status or runtime changes', () => {
  fixture.devices = [{ device_id: 'desktop', is_online: true, capabilities: { host_kind: 'desktop' } }]
  fixture.rows = [input('desktop')]
  const held = { conversationId: 'held', status: 'running', runtime: 'acp' }
  const other = { conversationId: 'other', status: 'running', runtime: 'acp' }
  fixture.directory.desktop = { cached: false, connected: true, sessions: [other, held] }
  watchPhoneSessionSendQueues('owner')
  const listener = vi.fn()
  const stop = fixture.start.mock.lastCall![1].subscribe(listener)
  try {
    const changed = fixture.subscribeDirectory.mock.lastCall![0]
    changed()
    expect(listener).toHaveBeenCalledOnce()
    other.status = 'stopped'; changed()
    expect(listener).toHaveBeenCalledOnce()
    held.status = 'stopped'; changed()
    held.runtime = 'pi'; changed()
    expect(listener).toHaveBeenCalledTimes(3)
  } finally { stop() }
})
