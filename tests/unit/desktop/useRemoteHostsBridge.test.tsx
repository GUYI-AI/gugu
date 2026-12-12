// @vitest-environment jsdom
import type { Device } from '@gugu/core/shared/types/chat'
import { CloudComputerWakeError } from '@gugu/core/cloud/cloudComputer'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRemoteHostsBridge } from '../../../apps/desktop/src/hooks/useRemoteHostsBridge'
import { findRemoteHostsBridge } from '../../../apps/desktop/src/session/shared/remote-hosts'

const fixture = vi.hoisted(() => ({
  devices: [] as Device[],
  loading: false,
  sshMachines: new Set(['ssh-host']),
  signIns: new Map(),
  linkProblems: new Map(),
  tunnels: { ready: ['tunnel-host'], problems: {} },
  wantTunnels: vi.fn(),
  sshUpgrade: vi.fn(async () => true),
  cloudUpgrade: vi.fn(async () => true),
  otherUpgrade: vi.fn(async () => true),
  wake: vi.fn(),
}))

vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({
  useDevicesStore: () => ({ devices: fixture.devices, loading: fixture.loading }),
}))
vi.mock('../../../apps/desktop/src/hooks/useSshMachines', () => ({ useSshMachineIds: () => fixture.sshMachines }))
vi.mock('../../../apps/desktop/src/hooks/useSshSignInStates', () => ({ useSshSignInStates: () => fixture.signIns }))
vi.mock('../../../apps/desktop/src/hooks/useSshLinkProblems', () => ({ useSshLinkProblems: () => fixture.linkProblems }))
vi.mock('../../../apps/desktop/src/hooks/useCloudComputerName', () => ({ useCloudComputerName: () => 'Cloud host' }))
vi.mock('../../../apps/desktop/src/lib/cloudComputer', () => ({
  useCloudComputer: () => null,
  cloudSnapshotOf: () => ({ deviceId: 'cloud-host' }),
  wakeAndWaitOnline: fixture.wake,
}))
vi.mock('../../../apps/desktop/src/lib/replica', () => ({ useReplica: () => ({ state: 'value', value: fixture.tunnels }) }))
vi.mock('../../../apps/desktop/src/lib/sshLinkChannel', () => ({
  canOpenTunnels: () => true,
  isSshMachine: (id: string) => fixture.sshMachines.has(id),
  requestSshServerUpgrade: fixture.sshUpgrade,
  signInSshMachine: vi.fn(),
  tunnelLinks: {},
  wantTunnels: fixture.wantTunnels,
}))
vi.mock('../../../apps/desktop/src/lib/remoteSessionHost', () => ({ openMachineSessionHostPipe: vi.fn() }))
vi.mock('../../../apps/desktop/src/lib/cloudVersionMatch', () => ({ requestCloudVersionMatch: fixture.cloudUpgrade }))
vi.mock('../../../apps/desktop/src/lib/serverVersionRetry', () => ({ retryServerVersionMatch: fixture.otherUpgrade }))
vi.mock('../../../apps/desktop/src/lib/devices/listDevicesOnceIdentified', () => ({ listDevicesOnceIdentified: vi.fn(async () => []) }))
vi.mock('../../../apps/desktop/src/session/renderer/lib/machine-clients', () => ({ reconnectMachine: vi.fn() }))

function device(id: string, extra: Partial<Device> = {}): Device {
  return {
    device_id: id, label: id, hostname: id, platform: 'linux',
    status: 'online', last_seen_at: '2026-12-01T00:00:00Z', is_online: true,
    capabilities: { terminals: [], runtimes: [] }, ...extra,
  }
}

function Host({ enabled }: { enabled: boolean }) {
  useRemoteHostsBridge(enabled, async () => null)
  return null
}

function bridge() {
  const installed = findRemoteHostsBridge()
  if (!installed) throw new Error('Remote hosts bridge was not installed')
  return installed
}

describe('remote hosts bridge', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    fixture.devices = []
    fixture.loading = false
    container = document.body.appendChild(document.createElement('div'))
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  it('updates a stable bridge when the device list arrives and removes it on disable', () => {
    fixture.loading = true
    act(() => root.render(<Host enabled />))
    const installed = bridge()
    expect(installed.devicesRead?.()).toBe(false)
    const onDevices = vi.fn()
    const stop = installed.subscribeDevices(onDevices)
    fixture.loading = false
    fixture.devices = [
      device('local-host', { is_current_device: true }),
      device('ssh-host'),
      device('tunnel-host', { capabilities: { terminals: [], runtimes: [], tunnel_relay: 'frp' } }),
    ]
    act(() => root.render(<Host enabled />))
    expect(bridge()).toBe(installed)
    expect(installed.devicesRead?.()).toBe(true)
    expect(installed.listDevices()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'ssh-host', directTerminal: true }),
      expect.objectContaining({ id: 'tunnel-host', directTerminal: true, viaTunnel: true }),
    ]))
    expect(installed.listDevices()).toHaveLength(2)
    expect(fixture.wantTunnels).toHaveBeenLastCalledWith([{ deviceId: 'tunnel-host', label: 'tunnel-host' }])
    expect(onDevices).toHaveBeenCalledOnce()
    stop()
    act(() => root.render(<Host enabled={false} />))
    expect(findRemoteHostsBridge()).toBeNull()
  })

  it('routes retry to the proper machine and preserves the cloud wake failure fields', async () => {
    act(() => root.render(<Host enabled />))
    const installed = bridge()
    await expect(installed.matchServerVersion?.('ssh-host', { retry: true })).resolves.toBe(true)
    await expect(installed.matchServerVersion?.('cloud-host', { retry: true })).resolves.toBe(true)
    await expect(installed.matchServerVersion?.('elsewhere', { retry: true })).resolves.toBe(true)
    expect(fixture.sshUpgrade).toHaveBeenCalledExactlyOnceWith('ssh-host', { force: true })
    expect(fixture.cloudUpgrade).toHaveBeenCalledExactlyOnceWith('cloud-host', true)
    expect(fixture.otherUpgrade).toHaveBeenCalledExactlyOnceWith('elsewhere')
    fixture.wake.mockRejectedValueOnce(new CloudComputerWakeError('refused', 'Fixture unavailable', 'credits_exhausted'))
    await expect(installed.wakeCloudComputer?.('cloud-host')).rejects.toMatchObject({
      reason: 'refused', code: 'credits_exhausted', message: 'Fixture unavailable',
    })
  })
})
