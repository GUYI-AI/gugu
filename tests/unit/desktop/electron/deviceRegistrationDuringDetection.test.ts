// GUYI-AI/gugu-dev#2902: a busy Windows computer needed more than the ten seconds the device's own look-up of agents had.
// Registration waited for it, so the whole computer stayed offline. The device now publishes what the dependency manager
// found, never waits for it, and never writes over the agents its row lists before it has them.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => '1.2.3' } }))

const { createDeviceRuntimeHostLoop, createLocalDeviceIdResolver, deterministicDeviceId } = await import('@gugu/core')
const { createDeviceSelfHost } = await import('../../../../apps/desktop/electron/device-self-host')
const { isolatedGuguEnv, MemoryRuntimeIdentityClient } = await import('../../../support/deviceRuntimeHarness')
const { until } = await import('../../../support/awaitCondition')

const USER_ID = 'user-1'
const MACHINE_ID = 'busy-windows-machine'
const DEVICE_ID = deterministicDeviceId(MACHINE_ID, USER_ID)
const auth = { getAuth: async () => ({ accessToken: 'token', userId: USER_ID }) }

type Row = { device_id: string; status: string; capabilities: Record<string, unknown> }
type Result = { error: null; count: number }

/**
 * The backend's device row: a registration writes `capabilities` whole (register_gugu_device), a presence update counts only
 * a row whose capabilities list runtimes. Everything else is the shared in-memory backend.
 */
function cloud(row: Row | null) {
  const base = new MemoryRuntimeIdentityClient([], { insertError: 'unused', singleError: 'unused' })
  const backend = { row, registrations: [] as unknown[], presenceUpdates: 0 }
  const update = (value: Record<string, unknown>) => ({
    eq: (_column: string, deviceId: string) => {
      const apply = (onlyListingRuntimes: boolean): Result => {
        const current = backend.row
        if (!current || current.device_id !== deviceId) return { error: null, count: 0 }
        if (onlyListingRuntimes && current.capabilities.runtimes == null) return { error: null, count: 0 }
        Object.assign(current, value)
        return { error: null, count: 1 }
      }
      const settle = (onlyListingRuntimes: boolean): PromiseLike<Result> => ({
        then: (resolve, reject) => Promise.resolve().then(() => apply(onlyListingRuntimes)).then(resolve, reject),
      })
      return Object.assign(settle(false), {
        not: () => { backend.presenceUpdates += 1; return settle(true) },
      })
    },
  })
  const register = (device: Record<string, unknown>) => {
    const capabilities = device.capabilities as Record<string, unknown>
    if (device.reserve_only) backend.row ??= { device_id: String(device.device_id), status: 'offline', capabilities }
    else {
      backend.registrations.push(capabilities.runtimes)
      backend.row = { device_id: String(device.device_id), status: 'online', capabilities }
    }
    return { data: { device_id: String(device.device_id), created: false }, error: null }
  }
  const client = new Proxy(base, {
    get(target, key) {
      if (key === 'from') return (table: string) => (table === 'gugu_devices'
        ? { ...target.from('gugu_devices'), update }
        : target.from(table as 'gugu_device_commands'))
      if (key === 'rpc') return async (fn: string, args: Record<string, unknown>) => (fn === 'register_gugu_device'
        ? register(args.p_device as Record<string, unknown>)
        : target.rpc(fn, args))
      const value = Reflect.get(target, key, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { client, backend }
}

/** A row this computer wrote before the update: it lists the agents found then. */
const rowListing = (runtimes: string[]): Row =>
  ({ device_id: DEVICE_ID, status: 'offline', capabilities: { host_kind: 'desktop', runtimes, host_runtime_capability: 1 } })

/** The desktop's wiring: the self host reads the dependency manager through the bridge; no list until it has looked. */
async function desktop(row: Row | null) {
  const env = await isolatedGuguEnv('gugu-2902-')
  const { client, backend } = cloud(row)
  const manager = { found: null as string[] | null }
  const { localCapabilities } = createDeviceSelfHost({
    runtimeReady: () => true, localDeviceId: async () => DEVICE_ID,
    loadEmdashBridge: () => ({ installedOfferedAgents: () => manager.found }),
  })
  const warn = vi.fn()
  const resolveDeviceId = createLocalDeviceIdResolver({
    ...auth, deviceKind: 'desktop', heartbeatClient: () => client as never, capabilities: localCapabilities,
    machineIdentifier: () => MACHINE_ID, env, warn,
  })
  const host = createDeviceRuntimeHostLoop({
    env, deviceKind: 'desktop', authProvider: auth, capabilities: localCapabilities, resolveDeviceId,
    machineIdentifier: () => MACHINE_ID, heartbeatIntervalMs: 20, superviseIntervalMs: 60_000,
    makeIdentityClient: () => client as never,
    runtimeBridge: { create: async () => {}, injectAgentInbox: async () => 'enqueued' as const, stop: async () => {} },
    subscribeCommandWake: ({ onSubscribed }) => { onSubscribed?.(); return () => undefined },
  })
  return { host, backend, manager, resolveDeviceId, warn }
}

const runtimesOf = (row: Row | null) => row?.capabilities.runtimes

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('this computer registers before the dependency manager has looked up its agents', () => {
  it('is online at once while the dependency manager never answers, and the agents its row lists stay', async () => {
    const { host, backend, resolveDeviceId, warn } = await desktop(rowListing(['codex', 'claude']))

    await expect(resolveDeviceId()).resolves.toBe(DEVICE_ID)
    host.start()
    try {
      await until('three heartbeats landed', () => backend.presenceUpdates >= 3)
      expect(backend.row).toMatchObject({ status: 'online' })
      expect(runtimesOf(backend.row)).toEqual(['codex', 'claude'])
      expect(backend.registrations).toEqual([])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      await host.stop()
    }
  })

  it('writes the agents the dependency manager found once it has them', async () => {
    const { host, backend, manager, resolveDeviceId } = await desktop(rowListing(['codex', 'claude']))
    await resolveDeviceId()
    host.start()
    try {
      await until('a heartbeat landed', () => backend.presenceUpdates >= 1)
      manager.found = ['codex', 'pi']
      await until('the row lists what was found', () => JSON.stringify(runtimesOf(backend.row)) === '["codex","pi"]')
      expect(backend.registrations).toEqual([['codex', 'pi']])
      expect(backend.row).toMatchObject({ status: 'online' })
    } finally {
      await host.stop()
    }
  })

  it('a computer without a row registers listing no agents, then lists them once found', async () => {
    const { host, backend, manager, resolveDeviceId } = await desktop(null)
    await expect(resolveDeviceId()).resolves.toBe(DEVICE_ID)
    host.start()
    try {
      await until('the new row is online', () => backend.row?.status === 'online')
      expect(runtimesOf(backend.row)).toEqual([])
      manager.found = ['codex']
      await until('the row lists what was found', () => JSON.stringify(runtimesOf(backend.row)) === '["codex"]')
    } finally {
      await host.stop()
    }
  })
})

describe('a host that registers once and sends no heartbeats (the headless web host)', () => {
  it('keeps the agents its row lists, and writes the found ones as soon as the dependency manager has them', async () => {
    const env = await isolatedGuguEnv('gugu-2902-headless-')
    const { client, backend } = cloud(rowListing(['codex', 'claude']))
    const manager = { found: null as string[] | null }
    let looked!: () => void
    const resolveDeviceId = createLocalDeviceIdResolver({
      ...auth, deviceKind: 'desktop', heartbeatClient: () => client as never, machineIdentifier: () => MACHINE_ID, env,
      capabilities: () => (manager.found ? { runtimes: manager.found } : {}),
      runtimesKnown: new Promise<void>((resolve) => { looked = resolve }),
      warn: (message) => { throw new Error(message) },
    })

    await expect(resolveDeviceId()).resolves.toBe(DEVICE_ID)
    expect(backend.row).toMatchObject({ status: 'online' })
    expect(runtimesOf(backend.row)).toEqual(['codex', 'claude'])

    manager.found = ['pi']
    looked()
    await until('the row lists what was found', () => JSON.stringify(runtimesOf(backend.row)) === '["pi"]')
    expect(backend.row).toMatchObject({ status: 'online' })
  })
})
