import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function loadForTest() {
  const state = { running: false, version: '1.2.3' }
  const detectDeviceCapabilities = vi.fn(async () => ({ terminal: true, app_version: 'stale' }))
  const localDeviceId = vi.fn<() => Promise<string | null>>().mockResolvedValue(null)
  const machineDisplayName = () => 'Fixture device'
  const hostname = () => 'fixture-host'
  const platform = () => 'linux'
  const app = { getVersion: () => state.version }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/device-self-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const host = runInNewContext(
    `${outputText}\nexports.createDeviceSelfHost({ runtimeReady, localDeviceId })`,
    {
      exports: {},
      require: (id: string) => {
        if (id === 'os') return { hostname, platform }
        if (id === 'electron') return { app }
        if (id === '@gugu/core') return { detectDeviceCapabilities }
        if (id === '@gugu/core/device/machineDisplayName') return { machineDisplayName }
        if (id === './device-agent-commands') return { deviceAgentCommands: () => [] }
        throw new Error(`Unexpected device self dependency: ${id}`)
      },
      runtimeReady: () => state.running,
      localDeviceId,
    },
  ) as { localCapabilitiesOnce: () => Promise<unknown>; getLocalDeviceSelfSnapshot: () => Promise<unknown> }
  return { host, state, detectDeviceCapabilities, localDeviceId }
}

describe('local device self snapshot', () => {
  it('shares the in-flight capability probe and keeps a successful result', async () => {
    const f = loadForTest()
    const first = f.host.localCapabilitiesOnce()
    expect(f.host.localCapabilitiesOnce()).toBe(first)
    await first
    expect(f.host.localCapabilitiesOnce()).toBe(first)
    expect(f.detectDeviceCapabilities).toHaveBeenCalledOnce()
  })

  it('retries after a failed capability probe', async () => {
    const f = loadForTest()
    f.detectDeviceCapabilities.mockRejectedValueOnce(new Error('probe timed out'))
    await expect(f.host.localCapabilitiesOnce()).rejects.toThrow('probe timed out')
    await expect(f.host.localCapabilitiesOnce()).resolves.toMatchObject({ terminal: true })
    expect(f.detectDeviceCapabilities).toHaveBeenCalledTimes(2)
  })

  it('waits for the host and an id, then reports the live app version', async () => {
    const f = loadForTest()
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toBeNull()
    expect(f.localDeviceId).not.toHaveBeenCalled()
    f.state.running = true
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toBeNull()
    expect(f.detectDeviceCapabilities).not.toHaveBeenCalled()
    f.localDeviceId.mockResolvedValue('device-1')
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toEqual({
      device_id: 'device-1', label: 'Fixture device', hostname: 'fixture-host', platform: 'linux',
      status: 'online', last_seen_at: expect.any(String), capabilities: { terminal: true, app_version: '1.2.3' },
    })
    f.state.version = '1.2.4'
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toMatchObject({ capabilities: { app_version: '1.2.4' } })
    expect(f.detectDeviceCapabilities).toHaveBeenCalledOnce()
  })
})
