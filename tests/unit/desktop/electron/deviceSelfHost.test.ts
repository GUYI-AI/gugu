import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function loadForTest() {
  const state = { running: false, version: '1.2.3', bridge: null as { installedOfferedAgents: () => string[] | null } | null }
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
    `${outputText}\nexports.createDeviceSelfHost({ runtimeReady, localDeviceId, loadEmdashBridge })`,
    {
      exports: {},
      require: (id: string) => {
        if (id === 'os') return { hostname, platform }
        if (id === 'electron') return { app }
        if (id === '@gugu/core/device/machineDisplayName') return { machineDisplayName }
        throw new Error(`Unexpected device self dependency: ${id}`)
      },
      runtimeReady: () => state.running,
      localDeviceId,
      loadEmdashBridge: () => state.bridge,
    },
  ) as { localCapabilities: () => unknown; getLocalDeviceSelfSnapshot: () => Promise<unknown> }
  return { host, state, localDeviceId }
}

describe('local device self snapshot', () => {
  it('lists the agents the dependency manager found, and none before it has looked', () => {
    const f = loadForTest()
    expect(f.host.localCapabilities()).toEqual({})
    f.state.bridge = { installedOfferedAgents: () => null }
    expect(f.host.localCapabilities()).toEqual({})
    f.state.bridge = { installedOfferedAgents: () => ['codex', 'claude'] }
    expect(f.host.localCapabilities()).toEqual({ runtimes: ['codex', 'claude'] })
  })

  it('waits for the host and an id, then reports the live app version', async () => {
    const f = loadForTest()
    f.state.bridge = { installedOfferedAgents: () => [] }
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toBeNull()
    expect(f.localDeviceId).not.toHaveBeenCalled()
    f.state.running = true
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toBeNull()
    f.localDeviceId.mockResolvedValue('device-1')
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toEqual({
      device_id: 'device-1', label: 'Fixture device', hostname: 'fixture-host', platform: 'linux',
      status: 'online', last_seen_at: expect.any(String), capabilities: { runtimes: [], app_version: '1.2.3' },
    })
    f.state.version = '1.2.4'
    await expect(f.host.getLocalDeviceSelfSnapshot()).resolves.toMatchObject({ capabilities: { app_version: '1.2.4' } })
  })
})
