// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import type { Device } from '@gugu/core/shared/types/chat'
import { DevicesProvider } from '../../../../apps/desktop/src/store/devices'
import { useDevicesStore } from '../../../../apps/desktop/src/store/devicesContext'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { deviceSessionsOf, liveDeviceSessions, publishDirectoryDevices, retainDeviceSessions, updateDeviceSessions } from '../../../../apps/desktop/src/session/renderer/lib/remote-sessions/session-directory'
import { DEVICE_HEARTBEAT_INTERVAL_MS } from '@gugu/core/shared/enums/deviceModels'
import type { DeviceSessionSummary } from '@gugu/core/shared/types/chat'
import { devicesModel, readCachedDevices } from '../../../../apps/desktop/src/store/devicesCache'
import { applyUpgradeEvent } from '../../../../apps/desktop/src/lib/sshLinkChannel'
import type { ChatContextValue } from '../../../../apps/desktop/src/store/chatContext'
// The devices read loads its module on first use: loaded here, so its answer lands inside the render's act whatever
// the machine's load (a first import outlasting act made React warn, which this cell reads as a failure).
await import('../../../../apps/desktop/src/store/devicesRead')
// The replica reads for the signed-in account, as the product publishes it.
;(await import('../../../../apps/desktop/src/lib/replica')).followRendererSession('SIGNED_IN', 'account-a')

const mocks = vi.hoisted(() => ({
  account: 'account-a',
  listDevices: vi.fn(),
  rereadMounts: vi.fn(async () => []),
  subscribeAccountRevision: vi.fn<ChatContextValue['subscribeAccountRevision']>(() => () => undefined),
  // Every subscriber to identification is kept.
  identified: new Set<() => void>(),
}))

vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: mocks.account } }) }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: { listDevices: mocks.listDevices } }))
// The assistant marker's resubscription watch (retiredAssistant, signal tier) rides the account's private bus: no socket in a unit test.
vi.mock('../../../../apps/desktop/src/lib/retiredAssistant', async (importOriginal) => ({ ...(await importOriginal<object>()), useRetiredAssistant: () => ({ state: 'value', value: { agentId: null, provisionDeviceId: null }, stale: false, error: null }) }))
vi.mock('../../../../apps/desktop/src/lib/groups/groupMounts', () => ({ myMounts: { isShown: () => true, refresh: mocks.rereadMounts, peek: () => ({ state: 'value', value: [] }) } }))
vi.mock('../../../../apps/desktop/src/store/chatContext', () => ({
  useChatStore: () => ({ subscribeAccountRevision: mocks.subscribeAccountRevision }),
}))
vi.mock('../../../../apps/desktop/src/platform', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../apps/desktop/src/platform')>()
  return {
    ...original,
    platform: new Proxy(original.platform, {
      get(target, key, receiver) {
        if (key === 'subscribeLocalDeviceIdentified') {
          return (listener: () => void) => { mocks.identified.add(listener); return () => { mocks.identified.delete(listener) } }
        }
        return Reflect.get(target, key, receiver)
      },
    }),
  }
})

function device(id: string, extra: Partial<Device> = {}): Device {
  return {
    device_id: id, label: id, hostname: id, platform: 'darwin', status: 'online', last_seen_at: '2026-10-27T00:00:00Z',
    capabilities: { runtimes: [] } as unknown as Device['capabilities'], machine_id: null, is_online: true, ...extra,
  } as Device
}

let seen: Device[] = []
function Probe() {
  seen = useDevicesStore().devices
  return null
}

const summary = (conversationId: string): DeviceSessionSummary => ({
  conversationId, projectId: 'p', title: conversationId, harness: 'codex', agentStatus: 'idle', lastInteractedAt: '2026-12-14T00:00:00Z', supported: true,
} as unknown as DeviceSessionSummary)
const digestOf = (...ids: string[]) => ids.map(summary)
/** A server-stamped `last_seen_at`, `n` seconds after the base. */
const at = (n: number) => new Date(Date.parse('2026-10-27T00:00:00Z') + n * 1000).toISOString()
/** What every reader of the directory shows for that machine (deviceSessionsOf: the session page, phone, pickers). */
const shown = (deviceId: string) => {
  const row = seen.find((one) => one.device_id === deviceId)
  return row ? deviceSessionsOf(row, liveDeviceSessions()).sessions.map((session) => session.conversationId) : null
}
const rowReads = () => mocks.listDevices.mock.calls.flatMap(([options]) => (options as { deviceIds?: string[] }).deviceIds ? [(options as { deviceIds: string[] }).deviceIds] : [])
const listed = (deviceId: string, ...ids: string[]) => {
  updateDeviceSessions(deviceId, { projects: [], sessions: ids.map((conversationId) => ({ conversationId, projectId: 'p', title: conversationId } as never)), cached: false, loading: false, error: null, connected: true, listedAt: Date.now() })
}
const beat = () => act(async () => { await vi.advanceTimersByTimeAsync(DEVICE_HEARTBEAT_INTERVAL_MS) })

function emitDeviceRevision(deviceId: string, tombstone: boolean) {
  const subscriptions = mocks.subscribeAccountRevision.mock.calls.filter(([events]) =>
    typeof events === 'string' ? events === 'device_changed' : events.includes('device_changed'))
  expect(subscriptions.length).toBeGreaterThan(0)
  return Promise.all(subscriptions.map(([, listener]) => listener([
    { revision: '9', event: 'device_changed', payload: { device_id: deviceId, kind: 'row', tombstone } },
  ])))
}

/** The next row read answers only when `answer` is called (with the rows as they were when it was asked). */
function holdNextRead(rows: ReadonlyMap<string, Device>) {
  let answer: (() => void) | undefined
  const asked = new Promise<void>((resolveAsked) => {
    mocks.listDevices.mockImplementationOnce(async ({ deviceIds }: { deviceIds?: string[] }) => {
      const then = [...rows.values()].filter((row) => !deviceIds || deviceIds.includes(row.device_id)).map((row) => ({ ...row }))
      resolveAsked()
      await new Promise<void>((resolve) => { answer = resolve })
      return then
    })
  })
  return { asked, answer: () => act(async () => { answer?.(); await Promise.resolve(); await Promise.resolve() }) }
}

/**
 * The heartbeat digest stands in for a machine whose live list this client does not have. While such a machine is
 * online nobody pushes its new digest: the client reads that machine's row once per heartbeat itself, and stops once it
 * has the live list or the machine goes offline. Machines with a live list cost no request and no timer.
 */
describe('DevicesProvider: online machines without a live list', () => {
  let harness: ReturnType<typeof createReactHarness>
  let rows: Map<string, Device>

  beforeEach(() => {
    notifyManager.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'account-a')
    localStorage.clear()
    seen = []
    retainDeviceSessions([])
    publishDirectoryDevices([])
    mocks.subscribeAccountRevision.mockClear()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    rows = new Map()
    mocks.listDevices.mockReset().mockImplementation(async ({ deviceIds }: { deviceIds?: string[] }) =>
      [...rows.values()].filter((row) => !deviceIds || deviceIds.includes(row.device_id)).map((row) => ({ ...row })))
    harness = createReactHarness()
  })

  afterEach(() => {
    harness.cleanup()
    vi.useRealTimers()
    retainDeviceSessions([])
  })

  async function mount(...devices: Device[]) {
    for (const row of devices) rows.set(row.device_id, row)
    await harness.render(createNode(DevicesProvider, {}, createNode(Probe)))
    await vi.waitFor(() => expect(readCachedDevices()).toHaveLength(devices.length))
    mocks.listDevices.mockClear()
  }

  it('reads an unlisted online machine once per heartbeat, and its readers follow the new digest', async () => {
    await mount(device('far', { session_digest: digestOf('a') }), device('near', { session_digest: digestOf('x') }))
    await act(async () => { listed('near', 'x') })
    expect(shown('far')).toEqual(['a'])

    rows.set('far', device('far', { session_digest: digestOf('a', 'b') }))
    rows.set('near', device('near', { session_digest: digestOf('x', 'y') }))
    expect(rowReads()).toEqual([])
    await beat()
    expect(rowReads()).toEqual([['far']])
    expect(shown('far')).toEqual(['a', 'b'])
    expect(shown('near')).toEqual(['x'])

    rows.set('far', device('far', { session_digest: digestOf('b') }))
    await beat()
    expect(rowReads()).toEqual([['far'], ['far']])
    expect(shown('far')).toEqual(['b'])
  })

  it('stops once the live list is read', async () => {
    await mount(device('far', { session_digest: digestOf('a') }))
    await beat()
    expect(rowReads()).toEqual([['far']])
    await act(async () => { listed('far', 'a', 'c') })
    mocks.listDevices.mockClear()
    await beat()
    await beat()
    expect(rowReads()).toEqual([])
    expect(shown('far')).toEqual(['a', 'c'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops once the machine goes offline, keeping the last digest it read', async () => {
    await mount(device('far', { session_digest: digestOf('a') }))
    await beat()
    expect(rowReads()).toEqual([['far']])
    // Going offline is a row change the account log still tells; its read brings the last digest.
    rows.set('far', device('far', { is_online: false, status: 'offline', session_digest: digestOf('a', 'last') }))
    await act(async () => { await emitDeviceRevision('far', false) })
    expect(seen[0]?.is_online).toBe(false)
    expect(shown('far')).toEqual(['a', 'last'])
    mocks.listDevices.mockClear()
    await beat()
    await beat()
    expect(rowReads()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('reads no phone: phone hosts report no digest, so its row has nothing new', async () => {
    const phone = (id: string, extra: Partial<Device['capabilities']>) => {
      const row = device(id)
      Object.assign(row.capabilities, { host_kind: 'phone', ...extra })
      return row
    }
    await mount(phone('js-phone', {}), phone('node-phone', { host_runtime_capability: 1, runtimes: ['pi'] }))
    expect(vi.getTimerCount()).toBe(0)
    await beat()
    await beat()
    expect(mocks.listDevices).not.toHaveBeenCalled()
  })

  // A heartbeat read writes only the digest, only onto a row still here, online and without a live list when it lands,
  // and only from a row no older than the cached one: what landed meanwhile (a removal, going offline, another machine's
  // revision, a newer digest) stays.
  it('a read on its way does not bring back a machine removed meanwhile', async () => {
    await mount(device('far', { session_digest: digestOf('a') }), device('kept'))
    await act(async () => { listed('kept') })
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    rows.delete('far')
    await act(async () => { await emitDeviceRevision('far', true) })
    expect(seen.map((row) => row.device_id)).toEqual(['kept'])
    await held.answer()
    expect(seen.map((row) => row.device_id)).toEqual(['kept'])
  })

  it('a read on its way does not undo going offline with the last digest', async () => {
    await mount(device('far', { session_digest: digestOf('a') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    rows.set('far', device('far', { is_online: false, status: 'offline', session_digest: digestOf('a', 'last') }))
    await act(async () => { await emitDeviceRevision('far', false) })
    expect(seen[0]).toMatchObject({ is_online: false })
    await held.answer()
    expect(seen[0]).toMatchObject({ is_online: false })
    expect(shown('far')).toEqual(['a', 'last'])
  })

  it('a read on its way does not land in the next account', async () => {
    await mount(device('far', { session_digest: digestOf('a') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    await act(async () => { followRendererSession('SIGNED_IN', 'account-b') })
    devicesModel.set([], [])
    await held.answer()
    expect(devicesModel.peekValue()).toEqual([])
    followRendererSession('SIGNED_IN', 'account-a')
  })

  it('a read on its way lands although another machine was revised meanwhile', async () => {
    await mount(device('far', { session_digest: digestOf('a') }), device('busy', { session_digest: digestOf('x') }))
    await act(async () => { listed('busy', 'x') })
    rows.set('far', device('far', { session_digest: digestOf('a', 'b') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    rows.set('busy', device('busy', { label: 'busy renamed', session_digest: digestOf('x', 'y') }))
    await act(async () => { await emitDeviceRevision('busy', false) })
    expect(seen.find((row) => row.device_id === 'busy')?.label).toBe('busy renamed')
    await held.answer()
    expect(shown('far')).toEqual(['a', 'b'])
    expect(seen.find((row) => row.device_id === 'busy')?.label).toBe('busy renamed')
  })

  it('in one read, the machine that went offline meanwhile keeps its revision and the other machine takes its digest', async () => {
    await mount(device('far', { session_digest: digestOf('a') }), device('busy', { session_digest: digestOf('x') }))
    rows.set('far', device('far', { session_digest: digestOf('a', 'b') }))
    rows.set('busy', device('busy', { session_digest: digestOf('x', 'stale') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    expect(rowReads().at(-1)?.slice().sort()).toEqual(['busy', 'far'])
    rows.set('busy', device('busy', { is_online: false, status: 'offline', session_digest: digestOf('x', 'last') }))
    await act(async () => { await emitDeviceRevision('busy', false) })
    await held.answer()
    expect(shown('far')).toEqual(['a', 'b'])
    expect(seen.find((row) => row.device_id === 'busy')).toMatchObject({ is_online: false })
    expect(shown('busy')).toEqual(['x', 'last'])
  })

  it('a machine changing on every beat does not keep another machine\'s reads from landing', async () => {
    await mount(device('far', { session_digest: digestOf('a0') }), device('busy', { session_digest: digestOf('x0') }))
    await act(async () => { listed('busy', 'x0') })
    let landed = 0
    for (let beatNo = 1; beatNo <= 10; beatNo += 1) {
      rows.set('far', device('far', { last_seen_at: at(beatNo), session_digest: digestOf(`a${beatNo}`) }))
      const held = holdNextRead(rows)
      await beat()
      await held.asked
      rows.set('busy', device('busy', { label: `busy ${beatNo}`, last_seen_at: at(beatNo), session_digest: digestOf(`x${beatNo}`) }))
      await act(async () => { await emitDeviceRevision('busy', false) })
      await held.answer()
      if (shown('far')?.[0] === `a${beatNo}`) landed += 1
    }
    expect(landed).toBe(10)
  })

  it('a read on its way does not cover a newer digest a revision brought meanwhile', async () => {
    await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
    rows.set('far', device('far', { last_seen_at: at(30), session_digest: digestOf('b') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    rows.set('far', device('far', { last_seen_at: at(60), session_digest: digestOf('b', 'c') }))
    await act(async () => { await emitDeviceRevision('far', false) })
    await held.answer()
    expect(shown('far')).toEqual(['b', 'c'])
  })

  it('a read on its way does not cover a later row with the same digest it started from', async () => {
    await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('c') }))
    rows.set('far', device('far', { last_seen_at: at(30), session_digest: digestOf('d') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    rows.set('far', device('far', { last_seen_at: at(60), session_digest: digestOf('c') }))
    await act(async () => { await emitDeviceRevision('far', false) })
    await held.answer()
    expect(shown('far')).toEqual(['c'])
  })

  it('a read on its way does not land on a row the SSH version check has since seen later', async () => {
    vi.stubGlobal('electronAPI', { invoke: vi.fn(async () => ({ ok: false, reason: 'outdated' })), eventOn: () => () => {} })
    try {
      await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
      rows.set('far', device('far', { last_seen_at: at(30), session_digest: digestOf('stale') }))
      const held = holdNextRead(rows)
      await beat()
      await held.asked
      // The version check's own read lands first: a later heartbeat, which it merges (time, status) without the digest.
      rows.set('far', device('far', { last_seen_at: at(60), session_digest: digestOf('a') }))
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'failed' }) })
      await vi.waitFor(() => expect(seen.find((row) => row.device_id === 'far')?.last_seen_at).toBe(at(60)))
      await held.answer()
      expect(shown('far')).toEqual(['a'])
    } finally {
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'done' }) })
      vi.unstubAllGlobals()
    }
  })

  it('a read on its way does not land on a machine whose live list came meanwhile', async () => {
    await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
    rows.set('far', device('far', { last_seen_at: at(30), session_digest: digestOf('b') }))
    const held = holdNextRead(rows)
    await beat()
    await held.asked
    await act(async () => { listed('far', 'live') })
    await held.answer()
    expect(shown('far')).toEqual(['live'])
    // The live list drops: readers fall back to the digest the cache had, not the answer that came while it was listed.
    await act(async () => { retainDeviceSessions([]) })
    expect(shown('far')).toEqual(['a'])
  })

  // Two heartbeat answers landing out of order: neither steps back from the other.
  const twoReads = async () => {
    await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
    const first = holdNextRead(new Map([['far', device('far', { last_seen_at: at(30), session_digest: digestOf('b') })]]))
    await beat()
    await first.asked
    const second = holdNextRead(new Map([['far', device('far', { last_seen_at: at(60), session_digest: digestOf('c') })]]))
    await beat()
    await second.asked
    return { first, second }
  }

  it('the earlier heartbeat answer landing first, then the later one, ends on the later one', async () => {
    const { first, second } = await twoReads()
    await first.answer()
    expect(shown('far')).toEqual(['b'])
    await second.answer()
    expect(shown('far')).toEqual(['c'])
  })

  it('the later heartbeat answer landing first is not stepped back by the earlier one', async () => {
    const { first, second } = await twoReads()
    await second.answer()
    expect(shown('far')).toEqual(['c'])
    await first.answer()
    expect(shown('far')).toEqual(['c'])
  })

  it('an earlier answer landing after a later one does not stay once the SSH check takes the machine offline', async () => {
    vi.stubGlobal('electronAPI', { invoke: vi.fn(async () => ({ ok: false, reason: 'outdated' })), eventOn: () => () => {} })
    try {
      const { first, second } = await twoReads()
      await second.answer()
      await first.answer()
      // The version check's read: the machine went offline later; its merge stops the timer and leaves the digest.
      rows.set('far', device('far', { last_seen_at: at(90), status: 'offline', is_online: false, session_digest: digestOf('c') }))
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'failed' }) })
      await vi.waitFor(() => expect(readCachedDevices().find((row) => row.device_id === 'far')?.is_online).toBe(false))
      expect(shown('far')).toEqual(['c'])
      await beat()
      expect(shown('far')).toEqual(['c'])
    } finally {
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'done' }) })
      vi.unstubAllGlobals()
    }
  })

  it('a time accepted for one account does not hold back the next account\'s answers', async () => {
    await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
    rows.set('far', device('far', { last_seen_at: at(60), session_digest: digestOf('a60') }))
    await beat()
    expect(shown('far')).toEqual(['a60'])
    // The next account has a machine with the same id, seen earlier than the time the first account accepted.
    rows.set('far', device('far', { last_seen_at: at(10), session_digest: digestOf('b10') }))
    mocks.account = 'account-b'
    try {
      await act(async () => { followRendererSession('SIGNED_IN', 'account-b') })
      await harness.render(createNode(DevicesProvider, {}, createNode(Probe)))
      await vi.waitFor(() => expect(shown('far')).toEqual(['b10']))
      rows.set('far', device('far', { last_seen_at: at(30), session_digest: digestOf('b30') }))
      await beat()
      expect(shown('far')).toEqual(['b30'])
    } finally {
      mocks.account = 'account-a'
      followRendererSession('SIGNED_IN', 'account-a')
    }
  })

  it('the SSH version check still merges a report whose time does not parse, as before', async () => {
    vi.stubGlobal('electronAPI', { invoke: vi.fn(async () => ({ ok: false, reason: 'outdated' })), eventOn: () => () => {} })
    try {
      await mount(device('far', { last_seen_at: at(0), session_digest: digestOf('a') }))
      await act(async () => { listed('far', 'a') })
      rows.set('far', device('far', { last_seen_at: 'not a time', status: 'offline', is_online: false }))
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'failed' }) })
      await vi.waitFor(() => expect(readCachedDevices().find((row) => row.device_id === 'far')?.last_seen_at).toBe('not a time'))
      expect(readCachedDevices().find((row) => row.device_id === 'far')).toMatchObject({ status: 'offline', is_online: false })
    } finally {
      await act(async () => { applyUpgradeEvent({ deviceId: 'far', phase: 'done' }) })
      vi.unstubAllGlobals()
    }
  })

  it('has no timer and no request when every online machine has its live list', async () => {
    await act(async () => { listed('one', 'a'); listed('two', 'b') })
    await mount(device('one', { session_digest: digestOf('a') }), device('two', { session_digest: digestOf('b') }), device('gone', { is_online: false, status: 'offline' }))
    expect(vi.getTimerCount()).toBe(0)
    await beat()
    await beat()
    expect(mocks.listDevices).not.toHaveBeenCalled()
  })
})
