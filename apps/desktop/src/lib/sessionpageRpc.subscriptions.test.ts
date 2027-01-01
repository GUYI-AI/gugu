// @vitest-environment jsdom
/**
 * The session page's subscriptions on a machine (`onMachineChannel`, `onMachineEvent`, `onLinkChange`) go to that machine's
 * window. On the desktop the window is the machine's shared client, which can be replaced (forgotten and taken back): the
 * subscriptions belong to the machine (`machineEventOn`, `machineLink`) and move to its next client. On the phone the window
 * is this file's own client and is never replaced.
 *
 * Can it judge false: subscribe the desktop on `machineClient(id).api.eventOn` again and the desktop case goes red; make the
 * phone branch anything but its own client (e.g. call itself) and the phone case goes red.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  desktop: false,
  bridgeInstalled: true,
  invoke: vi.fn(),
  machineEvents: [] as Array<{ deviceId: string; channel: string }>,
  machineLinks: [] as string[],
  phoneEvents: [] as string[],
  phoneHears: new Map<string, (data: unknown) => void>(),
  phoneLinkListeners: 0,
}))

vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => (state.desktop ? {} : null) }))
vi.mock('@renderer/lib/machine-clients', () => ({
  machineClient: () => state.bridgeInstalled ? {
    api: { invoke: state.invoke, eventOn: () => { throw new Error('a desktop subscription held on one client') } },
  } : null,
  machineEventOn: (deviceId: string, channel: string) => { state.machineEvents.push({ deviceId, channel }); return () => {} },
  machineLink: (deviceId: string) => {
    state.machineLinks.push(deviceId)
    return { state: () => 'open', onStateChange: () => () => {} }
  },
}))
vi.mock('@/lib/remoteSessionHost', () => ({ openPhoneSessionHostPipe: () => () => new Promise(() => {}) }))
vi.mock('@/session/shared/lib/ipc/session-host-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/session/shared/lib/ipc/session-host-client')>()),
  createSessionHostClient: () => ({
    api: { eventOn: (channel: string, cb: (data: unknown) => void) => { state.phoneEvents.push(channel); state.phoneHears.set(channel, cb); return () => {} } },
    state: () => 'open',
    onStateChange: () => { state.phoneLinkListeners += 1; return () => {} },
  }),
}))

const { onLinkChange, onMachineChannel, onMachineEvent, subscribeSessionErrors, unsubscribeSession } = await import('./sessionpageRpc')

beforeEach(() => {
  state.bridgeInstalled = true
  state.machineEvents = []
  state.machineLinks = []
  state.phoneEvents = []
  state.phoneLinkListeners = 0
})

describe('session page subscriptions on a machine', () => {
  it('on the desktop, belong to the machine (they move to its next client)', () => {
    state.desktop = true
    onMachineChannel('device-a', 'extensions.program.notified', () => {})
    onMachineEvent('device-a', { name: 'sessions.lifeView' }, () => {})
    onLinkChange('device-a', () => {})
    expect(state.machineEvents).toEqual([
      { deviceId: 'device-a', channel: 'extensions.program.notified' },
      { deviceId: 'device-a', channel: 'sessions.lifeView' },
    ])
    expect(state.machineLinks).toEqual(['device-a'])
    expect(state.phoneEvents).toEqual([])
  })

  it('returns the host promise or rejects if switching accounts removed the bridge before cleanup', async () => {
    state.desktop = true
    const pending = Promise.resolve()
    state.invoke.mockReturnValueOnce(pending)
    expect(unsubscribeSession('device-a', 'first')).toBe(pending)

    state.bridgeInstalled = false
    await expect(unsubscribeSession('device-a', 'last')).rejects.toMatchObject({ code: 'unreachable' })
  })

  it('on the phone, go to its own window of that machine', () => {
    state.desktop = false
    onMachineChannel('device-b', 'extensions.program.notified', () => {})
    onMachineEvent('device-b', { name: 'sessions.lifeView' }, () => {})
    onLinkChange('device-b', () => {})
    expect(state.phoneEvents).toEqual(['extensions.program.notified', 'sessions.lifeView'])
    expect(state.phoneLinkListeners).toBe(1)
    expect(state.machineEvents).toEqual([])
    expect(state.machineLinks).toEqual([])
  })

  it('on the phone, hear that the host ended a session\'s subscription, and why', () => {
    state.desktop = false
    const failed = vi.fn()
    subscribeSessionErrors('device-b', 'sub-1', failed)
    state.phoneHears.get('session-record:status.sub-1')?.({ subscriptionId: 'sub-1', error: { code: 'host_not_ready', message: 'not ready' } })
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'host_not_ready', message: 'not ready' }))
  })
})
