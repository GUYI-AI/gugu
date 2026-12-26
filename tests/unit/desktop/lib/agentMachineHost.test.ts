// Which line an agent's machine is asked over: a phone has no main process, so even its own agents go the device way.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ kind: 'electron', rpcOn: vi.fn(), machineRpc: vi.fn(), phoneRpc: vi.fn() }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { get kind() { return at.kind } } }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', () => ({ rpcOn: at.rpcOn }))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({ machineRpc: at.machineRpc, phoneRpc: at.phoneRpc }))
vi.mock('../../../../apps/desktop/src/hooks/useKnownPhoneAgent', () => ({ isKnownPhone: (deviceId: string) => deviceId.endsWith('phone') }))
vi.mock('../../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('../../../../apps/desktop/src/lib/sessionpageRpc', () => ({ SessionpageRpcError: class extends Error {} }))
vi.mock('../../../../apps/desktop/src/lib/replica', () => ({ replica: () => ({}) }))
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ dataClient: {} }))

const { machineHost } = await import('../../../../apps/desktop/src/lib/agentInstructions')

describe('machineHost', () => {
  beforeEach(() => { at.rpcOn.mockClear(); at.machineRpc.mockClear(); at.phoneRpc.mockClear() })

  it('asks a computer’s own main process for an agent that runs on it', () => {
    at.kind = 'electron'
    machineHost('this-computer', true)
    expect(at.rpcOn).toHaveBeenCalledWith(null)
    expect(at.machineRpc).not.toHaveBeenCalled()
  })

  it('asks a phone’s task host from a computer', () => {
    at.kind = 'electron'
    machineHost('a-phone', false)
    expect(at.phoneRpc).toHaveBeenCalledWith('a-phone')
    expect(at.rpcOn).not.toHaveBeenCalled()
  })

  it('asks a phone’s own agents over the device line', () => {
    at.kind = 'capacitor'
    machineHost('this-phone', true)
    expect(at.machineRpc).toHaveBeenCalledWith('this-phone')
    expect(at.rpcOn).not.toHaveBeenCalled()
  })
})
