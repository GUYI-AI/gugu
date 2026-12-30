import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PhoneAgentHostState } from '../../../../apps/desktop/src/mobile/local-agent/nativeAgent'

const test = vi.hoisted(() => ({
  watch: null as null | ((changed: () => void) => () => void),
  withLifecycle: false, active: true, appState: null as null | ((active: boolean) => void),
  authSignal: null as null | (() => void), accessToken: 'test-access',
  ownerId: 'mode-owner', authenticated: true, state: { ownerId: '', deviceId: '', status: 'ready', ready: true, sessions: [] } as PhoneAgentHostState,
  handoff: vi.fn((work: () => Promise<unknown>) => work()), configure: vi.fn(), stopHost: vi.fn(), hostState: vi.fn(), grants: vi.fn(), register: vi.fn(), rpcHost: vi.fn(), subscribe: vi.fn(),
  select: vi.fn(), readEq: vi.fn(), read: vi.fn(), update: vi.fn(), updateEq: vi.fn(), updated: vi.fn(), remove: vi.fn(),
  deviceInfo: vi.fn(), checkPermissions: vi.fn(), warn: vi.fn(),
}))
// Exercise the external store directly; no React tree is involved in lifecycle ordering.
vi.mock('react', () => ({ useSyncExternalStore: (subscribe: typeof test.watch, getSnapshot: () => unknown) => { test.watch = subscribe; return getSnapshot() } }))
vi.mock('../../../../apps/desktop/src/mobile/local-agent/nativeAgent', () => ({
  phoneAgentAvailable: () => true,
  nativeAgent: { configure: test.configure, stopHost: test.stopHost, grants: test.grants, hostState: test.hostState },
}))
vi.mock('../../../../apps/desktop/src/lib/phoneHostAuth', () => ({ withPhoneHostAuthHandoff: test.handoff, phoneHostSessionForHandoff: (session: unknown) => session }))
vi.mock('../../../../apps/desktop/src/lib/sessionPublication', () => ({ getRendererSession: () => test.authenticated ? ({ user: { id: test.ownerId }, access_token: test.accessToken, refresh_token: 'test-refresh', expires_at: 123 }) : null, observeRendererSession: (listener: () => void) => { test.authSignal = listener; return () => { test.authSignal = null } } }))
vi.mock('@gugu/core/cloud/config', () => ({ getSupabaseUrl: () => 'https://test.invalid', getSupabaseAnonKey: () => 'public-anon' }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  identityDb: { rpc: (_name: string, args: { p_device: unknown }) => test.register(args.p_device), from: () => ({ select: test.select, update: test.update }) },
}))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({ chatService: { removeDevice: test.remove } }))
vi.mock('../../../../apps/desktop/src/lib/connection', () => ({ listen: test.subscribe, send: async () => 'ok' }))
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ warn: test.warn, info: vi.fn(), error: vi.fn() }) }))
vi.mock('../../../../apps/desktop/src/platform', () => ({
  platform: {
    get subscribeAppActive() {
      if (!test.withLifecycle) return undefined
      return (listener: (active: boolean) => void) => {
        test.appState = listener
        listener(test.active)
        return () => { test.appState = null }
      }
    },
  },
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/nativePhoneActions', () => ({ nativePhoneActions: {
  deviceInfo: test.deviceInfo,
  checkPermissions: test.checkPermissions, specialStatus: async () => ({}), healthStatus: async () => ({}), setNotificationCollecting: async () => {},
} }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDataActions', () => ({ readPhoneDataStatus: async () => ({}) }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneActionCatalog', () => ({
  PHONE_ACTION_GROUPS: ['calendar', 'contacts', 'location', 'notifications', 'alarm', 'health', 'sms', 'recordings', 'photos'],
  buildPhoneActionsCapability: (grants: { calendar: boolean }, os: { runtime: { calendar?: string } }) => ({ v: 1, updated_at: '2026-10-20T00:00:00Z', actions: [{ name: 'calendar.events.list', available: grants.calendar && os.runtime.calendar === 'granted', permission: os.runtime.calendar }] }), capabilityFingerprint: JSON.stringify, phoneActionByName: () => undefined,
}))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneActionProvider', () => ({ createPhoneActionProvider: () => ({}), mergeCallRecord: () => [] }))
vi.mock('../../../../apps/desktop/src/mobile/phone-device/phoneDeviceRpcHost', () => ({ createPhoneDeviceRpcHost: test.rpcHost }))

import { startPhoneDevice, stopPhoneAgentHost, restartPhoneAgentHost, refreshPhoneDevice, quiescePhoneForAccountClosure, quiesceClosedPhoneOwner, PHONE_HEARTBEAT_MS, phoneOsState, usePhoneDevice as readSnapshot } from '../../../../apps/desktop/src/mobile/phone-device/phoneDeviceRuntime'
import { phoneHostFailed } from '../../../../apps/desktop/src/mobile/local-agent/phoneHostFailed'
import { phoneDeviceId, phoneInstallId, readPhoneDeviceSettings, setPhoneAgentHostEnabled, connectPhoneActionGroupChoice, setPhoneActionGroup } from '../../../../apps/desktop/src/mobile/phone-device/phoneDeviceSettings'
import { getLocaleSnapshot } from '../../../../apps/desktop/src/i18n/runtime'

/** The OS state as the one holder (the phoneOsState replica) has it. */
const osShown = () => { const reading = phoneOsState.peek(); return reading.state === 'value' ? reading.value : null }
function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const start = (hostEnabled: boolean) => startPhoneDevice({ userId: test.ownerId, hostEnabled, noticeAction: () => '', claimNotice: () => () => {} })
let stop: (() => void) | null = null
beforeEach(() => {
  vi.clearAllMocks()
  test.withLifecycle = false; test.active = true; test.accessToken = 'test-access'
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { get length() { return values.size }, key: (index: number) => [...values.keys()][index] ?? null, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } })
  phoneInstallId('owned-install', 'owned-registration')
  test.ownerId = crypto.randomUUID()
  test.authenticated = true
  test.state = { ownerId: test.ownerId, status: 'stopped', ready: false, sessions: [] }
  test.hostState.mockReset().mockImplementation(async () => test.state)
  test.stopHost.mockResolvedValue(undefined)
  test.grants.mockResolvedValue(undefined)
  test.register.mockImplementation(async (row: { device_id: string }) => ({ data: { device_id: row.device_id, created: true }, error: null }))
  const readQuery = { eq: test.readEq, maybeSingle: test.read }
  test.readEq.mockReturnValue(readQuery)
  test.select.mockReturnValue(readQuery)
  test.read.mockResolvedValue({ data: { capabilities: { host_kind: 'phone', runtimes: ['pi'], host_runtime_capability: 1, keep: 'unchanged' } }, error: null })
  const updateQuery = {
    eq: test.updateEq,
    // A heartbeat's presence update counts the rows that still list runtimes, as PostgREST answers count=exact.
    not: () => ({ then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => test.updated().then((value: { error: unknown }) => ({ ...value, count: value.error ? null : 1 })).then(resolve, reject) }),
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => test.updated().then(resolve, reject),
  }
  test.updateEq.mockReturnValue(updateQuery)
  test.update.mockReturnValue(updateQuery)
  test.updated.mockResolvedValue({ error: null })
  test.remove.mockResolvedValue(undefined)
  test.deviceInfo.mockResolvedValue({ manufacturer: 'Test', brand: 'Test', model: 'Phone', android: '15', sdk: 35, rom: null, device_name: null, app_version: 'test', package: 'app.gugu.chat.test', install_key: 'owned-install', registration_id: 'owned-registration' })
  test.checkPermissions.mockResolvedValue({ calendar: 'granted' })
  test.rpcHost.mockReturnValue({ beat: () => {}, dispose: () => {} })
  test.subscribe.mockReturnValue(() => {})
  test.configure.mockImplementation(async (config) => { test.state = { ...test.state, ownerId: config.ownerId, deviceId: config.deviceId }; return test.state })
})
afterEach(async () => {
  test.authenticated = true
  test.hostState.mockReset().mockImplementation(async () => test.state)
  stop?.(); stop = null
  await stopPhoneAgentHost(test.ownerId)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Consent on, no category: choosing one is the product's only way to turn consent on. */
function enablePhoneData(owner: string): void {
  connectPhoneActionGroupChoice(owner, 'alarm')
  setPhoneActionGroup(owner, 'alarm', false)
}

describe('one phone endpoint owns registration and RPC', () => {
  it('sends the same permission snapshot in the grants and action row when the auth handoff was waiting', async () => {
    const wait = deferred()
    const entered = deferred()
    test.handoff.mockImplementationOnce(async (work: () => Promise<unknown>) => {
      entered.resolve()
      await wait.promise
      return work()
    })
    setPhoneAgentHostEnabled(test.ownerId, true)
    connectPhoneActionGroupChoice(test.ownerId, 'calendar')
    stop = start(true)
    await entered.promise
    setPhoneActionGroup(test.ownerId, 'calendar', false)
    wait.resolve()
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledOnce())
    const sent = test.configure.mock.calls[0][0]
    expect(sent.grants.calendar).toBe(false)
    expect(sent.deviceRow.capabilities.actions.actions[0].available).toBe(false)
  })

  it.each([
    { initial: true, changes: [false], expected: [true, false] },
    { initial: false, changes: [true], expected: [false, true] },
    { initial: true, changes: [false, true, false], expected: [true, false] },
    { initial: true, changes: [false, true], expected: [true] },
    { initial: true, changes: [false], expected: [true, false], finish: 'reject' },
    { initial: true, changes: [false], expected: [true], finish: 'stop' },
  ])('hands off the latest permissions after configure settles: %j', async ({ initial, changes, expected, finish }) => {
    vi.useFakeTimers({ now: 0 })
    const pending = deferred()
    test.configure.mockReturnValueOnce(pending.promise)
    setPhoneAgentHostEnabled(test.ownerId, true)
    connectPhoneActionGroupChoice(test.ownerId, 'calendar')
    setPhoneActionGroup(test.ownerId, 'calendar', initial)
    stop = start(true)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(test.configure).toHaveBeenCalledOnce()
      for (const value of changes) setPhoneActionGroup(test.ownerId, 'calendar', value)
      await vi.advanceTimersByTimeAsync(0)
      expect(test.configure).toHaveBeenCalledOnce()
      if (finish === 'stop') stop()
      if (finish === 'reject') pending.reject(new Error('configure interrupted'))
      else pending.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(test.configure.mock.calls.map(([row]) => [row.grants.calendar, row.deviceRow.capabilities.actions.actions[0].available]))
        .toEqual(expected.map(value => [value, value]))
      expect(Date.now()).toBe(0)
    } finally { pending.resolve() }
  })

  it('drains original renderer work after native retired Auth without another ordinary native stop', async () => {
    const owner = test.ownerId
    setPhoneAgentHostEnabled(owner, true)
    stop = start(true)
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledOnce())
    test.authenticated = false
    await quiesceClosedPhoneOwner(owner)
    expect(readPhoneDeviceSettings(owner)).toMatchObject({ enabled: false, hostEnabled: false })
    expect(test.stopHost).not.toHaveBeenCalled()
    stop(); stop = null
    expect(test.stopHost).not.toHaveBeenCalled()
  })
  it('refuses original A cleanup before touching either preference when B is current', async () => {
    const original = test.ownerId, other = crypto.randomUUID()
    setPhoneAgentHostEnabled(original, true); setPhoneAgentHostEnabled(other, true)
    test.ownerId = other
    test.state = { ...test.state, ownerId: other }
    await expect(quiesceClosedPhoneOwner(original)).rejects.toMatchObject({ code: 'wrong_local_owner' })
    expect(readPhoneDeviceSettings(original).hostEnabled).toBe(true)
    expect(readPhoneDeviceSettings(other).hostEnabled).toBe(true)
    expect(test.stopHost).not.toHaveBeenCalled()
  })
  it('drains renderer publication for V2 while leaving the sealed native stop to native preparation', async () => {
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledOnce())
    await quiescePhoneForAccountClosure(test.ownerId)
    expect(readPhoneDeviceSettings(test.ownerId)).toMatchObject({ enabled: false, hostEnabled: false })
    expect(test.stopHost).not.toHaveBeenCalled()
    stop(); stop = null
    expect(test.stopHost).not.toHaveBeenCalled()
  })

  it.each([
    { data: null, error: { code: 'P0001', message: 'PHONE_DEVICE_ID_CONFLICT' } },
    { data: { device_id: 'historical-phone-id', created: false }, error: null },
  ])('does not subscribe or adopt a different binding after an invalid registration receipt: %j', async receipt => {
    test.register.mockResolvedValue(receipt)
    enablePhoneData(test.ownerId)
    stop = start(false)
    await vi.waitFor(() => expect(readSnapshot().link.state).toBe('error'))
    expect(readSnapshot().deviceId).toBe(phoneDeviceId('owned-registration', test.ownerId))
    expect(test.subscribe).not.toHaveBeenCalled()
    expect(test.update).not.toHaveBeenCalled()
    expect(test.remove).not.toHaveBeenCalled()
  })

  it.each(['configure', 'hostState'] as const)('restores the regular host poll after the first %s rejects', async (step) => {
    vi.useFakeTimers()
    setPhoneAgentHostEnabled(test.ownerId, true)
    test[step].mockRejectedValueOnce(new Error('temporary interruption'))
    stop = start(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(readSnapshot().link.state).toBe('error')
    test.state = { ...test.state, status: 'ready', ready: true }
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS)
    expect(readSnapshot().host?.ready).toBe(true)
    test.state = { ...test.state, status: 'failed', ready: false }
    await vi.advanceTimersByTimeAsync(2_000)
    expect(readSnapshot().host?.status).toBe('failed')
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS)
    test.hostState.mockClear()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(test.hostState).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS)
    expect(test.hostState).toHaveBeenCalledTimes(2)
  })

  it('turned on again after a stop: starting, then ready, and never a failure in between', async () => {
    vi.useFakeTimers()
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    test.state = { ...test.state, status: 'ready', ready: true }
    await vi.advanceTimersByTimeAsync(2_000)
    expect(readSnapshot().host?.status).toBe('ready')
    // The native side keeps saying "stopped" until it is configured again.
    test.stopHost.mockImplementation(async () => { test.state = { ...test.state, status: 'stopped', ready: false } })
    await stopPhoneAgentHost(test.ownerId)
    test.configure.mockImplementation(async () => test.state = { ...test.state, status: 'starting' })
    const seen: string[] = []
    const unwatch = test.watch!(() => {
      const { host, link } = readSnapshot()
      seen.push(phoneHostFailed(host, link.state === 'error') ? 'failed' : host?.status ?? 'nothing yet')
    })
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.advanceTimersByTimeAsync(2_000)
    test.state = { ...test.state, status: 'ready', ready: true }
    await vi.advanceTimersByTimeAsync(2_000)
    unwatch()
    expect(seen.filter((state, index) => state !== seen[index - 1])).toEqual(['nothing yet', 'starting', 'ready'])
  })

  it('parks a retry completing after inactivity; foreground reads once and starts one timer', async () => {
    vi.useFakeTimers({ now: 0 })
    test.withLifecycle = true
    setPhoneAgentHostEnabled(test.ownerId, true)
    test.configure.mockRejectedValueOnce(new Error('temporary interruption'))
    stop = start(true)
    await vi.advanceTimersByTimeAsync(0)
    const pendingConfigure = deferred<PhoneAgentHostState>()
    test.configure.mockReturnValueOnce(pendingConfigure.promise)
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS)
    expect(test.configure).toHaveBeenCalledTimes(2)
    const ready: PhoneAgentHostState = { ...test.state, status: 'ready', ready: true }
    test.state = ready
    test.appState?.(false)
    pendingConfigure.resolve(ready)
    await vi.advanceTimersByTimeAsync(4_000)
    expect.soft(test.hostState).toHaveBeenCalledOnce()
    expect(test.stopHost).not.toHaveBeenCalled()
    expect(test.register).not.toHaveBeenCalled()

    test.hostState.mockClear()
    test.checkPermissions.mockResolvedValue({ calendar: 'denied' })
    test.appState?.(true)
    test.appState?.(true)
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(test.hostState).toHaveBeenCalledOnce()
    expect(test.configure).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4_000)
    expect.soft(test.hostState).toHaveBeenCalledTimes(3)
    test.appState?.(false)
    await vi.advanceTimersByTimeAsync(4_000)
    expect.soft(test.hostState).toHaveBeenCalledTimes(3)
    expect(test.stopHost).not.toHaveBeenCalled()
  })

  it('shares a heartbeat/timer status read without blocking fresh credentials', async () => {
    vi.useFakeTimers({ now: 0 })
    test.withLifecycle = true
    setPhoneAgentHostEnabled(test.ownerId, true)
    test.state = { ...test.state, ready: true, status: 'ready' }
    stop = start(true)
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS - 1)
    const pending = deferred<PhoneAgentHostState>()
    test.hostState.mockClear().mockReturnValue(pending.promise)
    try {
      await vi.advanceTimersByTimeAsync(1)
      expect.soft(test.hostState).toHaveBeenCalledOnce()
      expect(test.configure).toHaveBeenCalledTimes(2)
      test.accessToken = 'renewed-test-access'
      test.authSignal?.()
      await vi.advanceTimersByTimeAsync(0)
      expect.soft(test.configure).toHaveBeenLastCalledWith(expect.objectContaining({ accessToken: 'renewed-test-access', locale: getLocaleSnapshot().resolvedLocale }))
      expect.soft(test.configure).toHaveBeenCalledTimes(3)
      expect.soft(test.hostState).toHaveBeenCalledOnce()
      expect.soft(test.stopHost).not.toHaveBeenCalled()
    } finally {
      pending.reject(new Error('synthetic status failure'))
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(readSnapshot().host).toMatchObject({ status: 'failed', error: 'synthetic status failure' })
    test.hostState.mockReset().mockResolvedValue(test.state)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(test.hostState).toHaveBeenCalledOnce()
    expect(readSnapshot().host?.ready).toBe(true)
  })

  it('does not start 2-second status reads on an initially inactive mount', async () => {
    vi.useFakeTimers({ now: 0 })
    test.withLifecycle = true
    test.active = false
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(test.configure).toHaveBeenCalledOnce()
    expect(test.hostState).toHaveBeenCalledOnce()
    expect(test.stopHost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PHONE_HEARTBEAT_MS - 4_000)
    expect(test.configure).toHaveBeenCalledTimes(2)
    expect(test.hostState).toHaveBeenCalledTimes(2)
  })

  it('takes a fresh foreground sample without waiting for or applying a parked poll', async () => {
    vi.useFakeTimers({ now: 0 })
    test.withLifecycle = true
    setPhoneAgentHostEnabled(test.ownerId, true)
    test.state = { ...test.state, ready: true, status: 'ready' }
    stop = start(true)
    await vi.advanceTimersByTimeAsync(0)
    const parked = deferred<PhoneAgentHostState>(), fresh = deferred<PhoneAgentHostState>()
    test.hostState.mockClear().mockReturnValueOnce(parked.promise).mockReturnValueOnce(fresh.promise)
    await vi.advanceTimersByTimeAsync(2_000)
    test.appState?.(false)
    await vi.advanceTimersByTimeAsync(1_000)
    test.appState?.(true)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect.soft(test.hostState).toHaveBeenCalledTimes(2)
      parked.reject(new Error('pre-foreground status failure'))
      await vi.advanceTimersByTimeAsync(2_000)
      expect.soft(readSnapshot().host?.status).toBe('ready')
      expect.soft(test.hostState).toHaveBeenCalledTimes(2)
    } finally {
      fresh.resolve({ ...test.state, lastHeartbeatAt: 123 })
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(readSnapshot().lastHeartbeatAt).toBe(123)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(test.hostState).toHaveBeenCalledTimes(3)
  })

  it('replaces an owner without waiting for a late UI read or publishing it into the new owner', async () => {
    vi.useFakeTimers({ now: 0 })
    test.withLifecycle = true
    setPhoneAgentHostEnabled(test.ownerId, true)
    test.state = { ...test.state, ready: true, status: 'ready' }
    stop = start(true)
    await vi.advanceTimersByTimeAsync(0)
    const stale = deferred<PhoneAgentHostState>()
    test.hostState.mockReturnValueOnce(stale.promise)
    await vi.advanceTimersByTimeAsync(2_000)
    test.ownerId = crypto.randomUUID()
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(readSnapshot().host?.ownerId).toBe(test.ownerId)
    } finally {
      stale.reject(new Error('old owner status failure'))
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(readSnapshot().host).toMatchObject({ ownerId: test.ownerId, ready: true })
    test.hostState.mockClear()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(test.hostState.mock.calls).toEqual([[{ ownerId: test.ownerId }], [{ ownerId: test.ownerId }]])
  })

  it('logs a sanitized reason when the periodic native host read fails', async () => {
    vi.useFakeTimers()
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(test.configure).toHaveBeenCalled()
    const token = 'SYNTHETIC_TOKEN_MUST_NOT_APPEAR'
    test.hostState.mockRejectedValueOnce(new Error(`Native host status unavailable: Authorization: Bearer ${token}`))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(readSnapshot().host?.status).toBe('failed')
    expect(test.warn).toHaveBeenCalledWith({ error: expect.stringContaining('Native host status unavailable:') }, 'phone agent host status read failed')
    expect(JSON.stringify(test.warn.mock.calls)).not.toContain(token)
  })

  it.each([false, true])('restarts after native exit without reading or removing the device row (snapshot unreadable: %s)', async (unreadable) => {
    const exiting = deferred()
    setPhoneAgentHostEnabled(test.ownerId, true)
    if (unreadable) test.hostState.mockRejectedValue(new Error('Invalid host snapshot'))
    test.stopHost.mockReturnValueOnce(exiting.promise)
    const restarting = restartPhoneAgentHost(test.ownerId)
    try {
      expect(readPhoneDeviceSettings(test.ownerId).hostEnabled).toBe(false)
      expect(test.stopHost).toHaveBeenCalledWith({ ownerId: test.ownerId, clearCredentials: true })
      expect(test.remove).not.toHaveBeenCalled()
      exiting.resolve()
      await restarting
      expect(readPhoneDeviceSettings(test.ownerId).hostEnabled).toBe(true)
      expect(test.hostState).not.toHaveBeenCalled()
      expect(test.select).not.toHaveBeenCalled()
      expect(test.update).not.toHaveBeenCalled()
      expect(test.remove).not.toHaveBeenCalled()
    } finally { exiting.resolve(); await restarting.catch(() => undefined) }
  })

  it('reports unknown sessions after explicit stop without deleting the phone address', async () => {
    test.hostState.mockRejectedValue(new Error('Invalid host snapshot'))
    setPhoneAgentHostEnabled(test.ownerId, true)
    await expect(stopPhoneAgentHost(test.ownerId)).rejects.toThrow('Invalid host snapshot')
    expect(test.stopHost).toHaveBeenCalledWith({ ownerId: test.ownerId, clearCredentials: true })
    expect(readPhoneDeviceSettings(test.ownerId).hostEnabled).toBe(false)
    expect(test.remove).not.toHaveBeenCalled()
  })

  it('does not register or subscribe the action-only endpoint until the native process actually exited', async () => {
    const exiting = deferred()
    test.stopHost.mockReturnValueOnce(exiting.promise)
    enablePhoneData(test.ownerId)
    stop = start(false)
    try {
      await vi.waitFor(() => expect(test.stopHost).toHaveBeenCalledOnce())
      expect(test.register).not.toHaveBeenCalled()
      expect(test.rpcHost).not.toHaveBeenCalled()
      expect(test.subscribe).not.toHaveBeenCalled()
      exiting.resolve()
      await vi.waitFor(() => expect(test.subscribe).toHaveBeenCalledOnce())
      expect(test.register).toHaveBeenCalledOnce()
      expect(test.configure).not.toHaveBeenCalled()
    } finally { exiting.resolve() }
  })

  it('keeps a same-owner host through a root remount, then drains it before switching to action-only mode', async () => {
    enablePhoneData(test.ownerId)
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledOnce())
    stop()
    stop = start(true)
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledTimes(2))
    expect(test.stopHost).not.toHaveBeenCalled()
    expect(test.register).not.toHaveBeenCalled()
    expect(test.rpcHost).not.toHaveBeenCalled()
    const exiting = deferred()
    test.stopHost.mockReturnValueOnce(exiting.promise)
    setPhoneAgentHostEnabled(test.ownerId, false)
    stop()
    stop = start(false)
    try {
      await vi.waitFor(() => expect(test.stopHost).toHaveBeenCalledOnce())
      expect(test.register).not.toHaveBeenCalled()
      expect(test.subscribe).not.toHaveBeenCalled()
      exiting.resolve()
      await vi.waitFor(() => expect(test.subscribe).toHaveBeenCalledOnce())
      expect(test.register).toHaveBeenCalledOnce()
    } finally { exiting.resolve() }
  })

  it('keeps the real device row offline when a stopped native host has persisted Agents', async () => {
    const deviceId = phoneDeviceId(phoneInstallId('owned-install', 'owned-registration'), test.ownerId)
    test.state = { ownerId: test.ownerId, deviceId, ready: false, status: 'stopped', sessions: [{ sessionId: 'session-1', agentUserId: 'agent-1', displayName: 'Phone task', chatId: 'real-dm', status: 'idle', modelId: 'test-model' }] }
    await stopPhoneAgentHost(test.ownerId)
    expect(test.remove).not.toHaveBeenCalled()
    expect(test.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'offline', capabilities: { host_kind: 'phone', runtimes: [], host_runtime_capability: 1, keep: 'unchanged' } }))
    // The row is addressed by owner and device; the order the query builder is called in is not behaviour.
    const filters = { user_id: test.ownerId, device_id: deviceId }
    expect(Object.fromEntries(test.readEq.mock.calls)).toEqual(filters)
    expect(test.readEq).toHaveBeenCalledTimes(2)
    expect(Object.fromEntries(test.updateEq.mock.calls)).toEqual(filters)
    expect(test.updateEq).toHaveBeenCalledTimes(2)
  })

  it('still removes an action-only phone without task history', async () => {
    const deviceId = phoneDeviceId(phoneInstallId('owned-install', 'owned-registration'), test.ownerId)
    await stopPhoneAgentHost(test.ownerId)
    expect(test.remove).toHaveBeenCalledWith(deviceId)
    expect(test.select).not.toHaveBeenCalled()
    expect(test.update).not.toHaveBeenCalled()
  })

  it('registers the full row again when the WebView endpoint resumes after the embedded host', async () => {
    enablePhoneData(test.ownerId)
    stop = start(false)
    await vi.waitFor(() => expect(test.register).toHaveBeenCalledOnce())
    stop(); stop = null
    // The embedded host owns the row while it runs; the WebView endpoint writes nothing then.
    setPhoneAgentHostEnabled(test.ownerId, true)
    stop = start(true)
    await vi.waitFor(() => expect(test.configure).toHaveBeenCalledOnce())
    expect(test.register).toHaveBeenCalledOnce()
    stop(); stop = null
    // Turning the host off starts a new WebView endpoint, with no record of what an earlier one published.
    setPhoneAgentHostEnabled(test.ownerId, false)
    stop = start(false)
    await vi.waitFor(() => expect(test.register).toHaveBeenCalledTimes(2))
    expect(test.register.mock.lastCall?.[0].capabilities.host_kind).toBe('phone')
  })

  it('keeps a newer revoked permission reading when an older heartbeat finishes later', async () => {
    vi.useFakeTimers()
    enablePhoneData(test.ownerId)
    stop = start(false)
    await vi.waitFor(() => expect(test.register).toHaveBeenCalledOnce())
    const old = deferred<{ calendar: string }>()
    test.checkPermissions.mockReturnValueOnce(old.promise).mockResolvedValue({ calendar: 'denied' })
    vi.advanceTimersByTime(PHONE_HEARTBEAT_MS)
    const refreshed = refreshPhoneDevice()
    try {
      await vi.waitFor(() => expect(osShown()?.runtime.calendar).toBe('denied'))
      old.resolve({ calendar: 'granted' })
      await refreshed
      expect(osShown()?.runtime.calendar).toBe('denied')
      expect(test.register.mock.lastCall?.[0].capabilities.actions.actions[0].available).toBe(false)
    } finally { old.resolve({ calendar: 'granted' }); await refreshed }
  })

  it('orders concurrent settings reads while neither phone endpoint is running', async () => {
    const old = deferred<{ calendar: string }>()
    test.checkPermissions.mockReturnValueOnce(old.promise).mockResolvedValue({ calendar: 'denied' })
    const first = refreshPhoneDevice()
    try {
      await refreshPhoneDevice()
      expect(osShown()?.runtime.calendar).toBe('denied')
      old.resolve({ calendar: 'granted' })
      await first
      expect(osShown()?.runtime.calendar).toBe('denied')
    } finally { old.resolve({ calendar: 'granted' }); await first }
  })

  it('invalidates an off-page permission read when a new endpoint starts', async () => {
    const old = deferred<{ calendar: string }>()
    test.checkPermissions.mockReturnValueOnce(old.promise).mockResolvedValue({ calendar: 'denied' })
    const offRead = refreshPhoneDevice()
    enablePhoneData(test.ownerId)
    stop = start(false)
    try {
      await vi.waitFor(() => expect(test.register).toHaveBeenCalledOnce())
      const running = readSnapshot()
      old.resolve({ calendar: 'granted' })
      await offRead
      expect(readSnapshot()).toEqual(running)
      expect(osShown()?.runtime.calendar).toBe('denied')
    } finally { old.resolve({ calendar: 'granted' }); await offRead }
  })

  it('does not let a stopped boot publish OS or device identity after a new settings read', async () => {
    const old = deferred<{ calendar: string }>()
    test.checkPermissions.mockReturnValueOnce(old.promise).mockResolvedValue({ calendar: 'denied' })
    enablePhoneData(test.ownerId)
    stop = start(false)
    try {
      await vi.waitFor(() => expect(test.checkPermissions).toHaveBeenCalledOnce())
      stop()
      await refreshPhoneDevice()
      old.resolve({ calendar: 'granted' })
      await stopPhoneAgentHost(test.ownerId)
      expect(readSnapshot()).toMatchObject({ link: { state: 'off' }, deviceId: null })
      expect(osShown()?.runtime.calendar).toBe('denied')
      expect(test.register).not.toHaveBeenCalled()
      expect(test.subscribe).not.toHaveBeenCalled()
    } finally { old.resolve({ calendar: 'granted' }) }
  })

  it('stops before using a late deviceInfo response to bind or create the old endpoint', async () => {
    const old = deferred<Record<string, unknown>>()
    test.deviceInfo.mockReturnValueOnce(old.promise)
    enablePhoneData(test.ownerId)
    stop = start(false)
    try {
      await vi.waitFor(() => expect(test.deviceInfo).toHaveBeenCalledOnce())
      stop()
      const stopped = readSnapshot()
      old.resolve({ model: 'old phone', install_key: 'stale-install' })
      await stopPhoneAgentHost(test.ownerId)
      expect(readSnapshot()).toEqual(stopped)
      expect(test.rpcHost).not.toHaveBeenCalled()
      expect(test.checkPermissions).not.toHaveBeenCalled()
      expect(test.register).not.toHaveBeenCalled()
    } finally { old.resolve({ install_key: 'stale-install' }) }
  })

  it('a re-read that fails is the reading\'s failure, ❌ the earlier answer left standing as now', async () => {
    await refreshPhoneDevice()
    expect(osShown()?.runtime.calendar).toBe('granted')
    test.checkPermissions.mockRejectedValue(new Error('the system did not answer'))
    await expect(refreshPhoneDevice()).rejects.toThrow('the system did not answer')
    await vi.waitFor(() => {
      const reading = phoneOsState.peek()
      expect(reading.state === 'value' ? reading.error?.message : reading.state).toBe('the system did not answer')
    })
  })

  it('keeps nothing of the OS state across restarts', async () => {
    await refreshPhoneDevice()
    expect(osShown()?.runtime.calendar).toBe('granted')
    const kept = Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index)!) ?? '')
    expect(kept.filter((value) => value.includes('phoneOsState'))).toEqual([])
  })

  it('lets a foreground refresh wait for boot without superseding or blocking initial registration', async () => {
    const boot = deferred<{ calendar: string }>()
    test.checkPermissions.mockReturnValueOnce(boot.promise)
    enablePhoneData(test.ownerId)
    stop = start(false)
    let refreshed: Promise<void> | undefined
    try {
      await vi.waitFor(() => expect(test.checkPermissions).toHaveBeenCalledOnce())
      refreshed = refreshPhoneDevice()
      await Promise.resolve()
      expect(test.checkPermissions).toHaveBeenCalledOnce()
      boot.resolve({ calendar: 'granted' })
      await refreshed
      expect(test.register).toHaveBeenCalledOnce()
      expect(test.subscribe).toHaveBeenCalledOnce()
      expect(osShown()?.runtime.calendar).toBe('granted')
    } finally { boot.resolve({ calendar: 'granted' }); await refreshed }
  })
})
