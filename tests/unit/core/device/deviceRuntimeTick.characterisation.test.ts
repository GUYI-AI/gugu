import { describe, expect, test, vi } from 'vitest'
import { runDeviceRuntimeTick, syncDeviceHeartbeat, type DeviceRuntimeTickInput } from '@gugu/core/cloud/deviceRuntime'
import { DeviceOperationTimeoutError } from '@gugu/core/cloud/deviceOperationTimeouts'
import type { PublishedDeviceRows } from '@gugu/core/cloud/deviceRegistration'
import { MemoryDeviceCommandClient, MemoryHeartbeatClient } from '../../../support/deviceRuntimeHarness'

const OWNER = 'b13d392c-963e-4bae-a43b-b8e3d4cd2a54'
const DEVICE = 'feb69a88-23d1-4ab0-9d1b-62b5087fca61'
const INSTANCE = 'fixture-runtime'
const NOW = '2026-01-01T01:02:03.000Z'
const CAPABILITIES = { terminals: [], runtimes: ['codex'] }

function tickFixture(commandClient = new MemoryDeviceCommandClient([])): DeviceRuntimeTickInput {
  return {
    userId: OWNER,
    deviceKind: 'desktop',
    deviceId: DEVICE,
    commandClient,
    instanceId: INSTANCE,
    skipInstanceLeaseRenewal: true,
    heartbeatClient: new MemoryHeartbeatClient(),
    capabilities: CAPABILITIES,
    machineIdentifier: () => 'fixture-machine',
    nowIso: () => NOW,
    label: () => 'Fixture device',
  }
}

describe('device runtime tick phase ordering', () => {
  test.each([false, true])('leases before orphan recovery and claim, skipInstanceLeaseRenewal = %s', async (skipInstanceLeaseRenewal) => {
    const commandClient = new MemoryDeviceCommandClient([])
    const events: string[] = []
    const originalRpc = commandClient.rpc.bind(commandClient)
    vi.spyOn(commandClient, 'rpc').mockImplementation((fn, args) => {
      events.push(fn)
      return originalRpc(fn, args)
    })

    await expect(runDeviceRuntimeTick({
      ...tickFixture(commandClient),
      syncHeartbeat: false,
      skipInstanceLeaseRenewal,
      recoverOrphanedCommands: true,
      onPhase: (phase) => { events.push(phase) },
    }, {})).resolves.toEqual({ deviceId: DEVICE, heartbeat: 'skipped', commands: [], recoveredOrphans: 0 })

    expect(events).toEqual([
      ...(skipInstanceLeaseRenewal ? [] : ['runtime_instance_heartbeat']),
      'lease', 'recover_orphaned_device_commands', 'orphans', 'claim', 'fetch_fair_pending_device_commands',
    ])
  })

  test('reports a heartbeat error and still reaches claim', async () => {
    const commandClient = new MemoryDeviceCommandClient([])
    const rpc = vi.spyOn(commandClient, 'rpc')
    const failure = new Error('fixture heartbeat failure')
    const onHeartbeatError = vi.fn()
    await expect(runDeviceRuntimeTick({
      ...tickFixture(commandClient),
      machineIdentifier: () => { throw failure },
      onHeartbeatError,
    }, {})).resolves.toEqual({ deviceId: DEVICE, heartbeat: 'error', commands: [], recoveredOrphans: 0 })

    expect(onHeartbeatError).toHaveBeenCalledWith(failure)
    expect(rpc.mock.calls[0]?.[0]).toBe('fetch_fair_pending_device_commands')
    expect(onHeartbeatError.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[0]!)
  })

  test('stops before claim when the device operation times out', async () => {
    const commandClient = new MemoryDeviceCommandClient([])
    const rpc = vi.spyOn(commandClient, 'rpc')
    const onHeartbeatError = vi.fn()
    const onPhase = vi.fn()
    const timeout = new DeviceOperationTimeoutError('device machine identifier', 25)
    await expect(runDeviceRuntimeTick({
      ...tickFixture(commandClient),
      machineIdentifier: () => { throw timeout },
      onHeartbeatError,
      onPhase,
    }, {})).rejects.toBe(timeout)

    expect(onHeartbeatError).not.toHaveBeenCalled()
    expect(onPhase).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  test('re-registers a device when a cached presence update finds no row', async () => {
    const client = new MemoryHeartbeatClient()
    const table = client.from('gugu_devices')
    const update = vi.fn((value: Parameters<typeof table.update>[0], _options?: { count: 'exact' }) => ({
      eq: (column: 'device_id', deviceId: string) => Object.assign(
        table.update(value).eq(column, deviceId),
        { not: async () => ({ error: null, count: 0 }) },
      ),
    }))
    vi.spyOn(client, 'from').mockReturnValue({ ...table, update })
    const capabilities: PublishedDeviceRows = new Map()
    const options = {
      userId: OWNER,
      deviceKind: 'desktop' as const,
      deviceId: DEVICE,
      nowIso: () => NOW,
      capabilities: CAPABILITIES,
      machineIdentifier: () => 'fixture-machine',
      hostname: () => 'fixture-host',
      label: () => 'Fixture device',
      platform: () => 'linux',
    }
    await syncDeviceHeartbeat(client, options, {}, capabilities)
    const registered = capabilities.get(DEVICE)
    expect(registered).toBeDefined()
    expect(client.upserts).toHaveLength(1)

    await syncDeviceHeartbeat(client, options, {}, capabilities)
    expect(update).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: 'online', last_seen_at: NOW }), { count: 'exact' })
    expect(client.upserts).toHaveLength(2)
    expect(client.upserts[1]).toEqual(client.upserts[0])
    expect(capabilities.get(DEVICE)).toEqual(registered)
  })
})
