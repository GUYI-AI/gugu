import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type RowSources = { sessionDigest: (limit: number) => unknown; deviceActions: () => unknown }
type ResolverInputs = RowSources & {
  label?: () => string
  getAuth: () => Promise<unknown>
  heartbeatClient: (token: string) => unknown
  capabilities: () => unknown
  warn: (message: string) => void
}

function setup(SERVER_MODE: boolean) {
  const env = { GUGU_SERVER_ACCOUNT: 'account' }
  const serverDeviceLabel = vi.fn((_env: unknown) => 'Server alias')
  const resolve = vi.fn(async () => 'device')
  const createLocalDeviceIdResolver = vi.fn((_options: ResolverInputs) => resolve)
  const announceLocalDeviceIdentity = vi.fn((_resolve: typeof resolve, _announce: (id: string) => void) => resolve)
  const liveWindow = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const destroyedWindow = { isDestroyed: () => true, webContents: { send: vi.fn() } }
  const BrowserWindow = { getAllWindows: () => [liveWindow, destroyedWindow] }
  const getAuth = vi.fn(async () => ({ accessToken: 'owner token' }))
  const deviceHeartbeatLogger = { warn: vi.fn() }
  const makeIdentityClient = vi.fn((_token: string) => 'identity client')
  const localCapabilities = vi.fn(() => ['shell'])
  const sessionpageSessionDigest = vi.fn((_limit: number) => ['session'])
  const loadEmdashBridge = vi.fn<() => { sessionpageSessionDigest: typeof sessionpageSessionDigest } | null>(() => null)
  const deviceActionsRuntime = vi.fn(() => ({ capability: () => ['file-open'] }))
  const globals = {
    SERVER_MODE, process: { env },
    serverDeviceLabel, createLocalDeviceIdResolver, announceLocalDeviceIdentity,
    BrowserWindow, state: { authProvider: { getAuth }, deviceRuntimeHost: null as object | null }, deviceHeartbeatLogger, makeIdentityClient,
    createDeviceSelfHost: vi.fn((_options: { runtimeReady: () => boolean }) => ({ localCapabilities })), loadEmdashBridge, deviceActionsRuntime,
    deviceKind: () => SERVER_MODE ? 'server' : 'desktop',
    correctIpLikeDeviceLabel: vi.fn(async (_getAuth: unknown, _deviceId: string, _label: string) => undefined),
    machineDisplayName: () => 'Studio Mac',
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const { localCapabilities, getLocalDeviceSelfSnapshot }')
  const end = source.indexOf('// The window chrome\'s IPC', start)
  if (start < 0 || end < 0) throw new Error('Missing device heartbeat wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}
    ;({ heartbeatRowSources, deviceLabelOption, localDeviceId })
  `, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/device-heartbeat-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDeviceHeartbeatHost = runInNewContext(`${helperJs}\nexports.createDeviceHeartbeatHost`, {
    exports: {}, require: () => globals, process: globals.process,
  })
  const host = runInNewContext(outputText, { ...globals, createDeviceHeartbeatHost }) as {
    heartbeatRowSources: RowSources
    deviceLabelOption: { label?: () => string }
    localDeviceId: typeof resolve
  }
  const heartbeat = createLocalDeviceIdResolver.mock.calls[0][0]
  return {
    ...host, heartbeat, ...globals, env, getAuth, sessionpageSessionDigest,
    liveWindow, destroyedWindow, resolve, localCapabilities,
  }
}

describe('device identity and heartbeat wiring', () => {
  it('uses the same live digest and action sources for identification and periodic heartbeats', async () => {
    const f = setup(true)
    expect(f.heartbeat.label).toBe(f.deviceLabelOption.label)
    expect(f.heartbeat.label?.()).toBe('Server alias')
    expect(f.serverDeviceLabel).toHaveBeenCalledExactlyOnceWith(f.env)
    expect(f.heartbeat.sessionDigest).toBe(f.heartbeatRowSources.sessionDigest)
    expect(f.heartbeat.deviceActions).toBe(f.heartbeatRowSources.deviceActions)
    expect(f.heartbeat.sessionDigest(3)).toEqual([])
    f.loadEmdashBridge.mockReturnValueOnce({ sessionpageSessionDigest: f.sessionpageSessionDigest })
    expect(f.heartbeat.sessionDigest(3)).toEqual(['session'])
    expect(f.sessionpageSessionDigest).toHaveBeenCalledExactlyOnceWith(3)
    expect(f.heartbeat.deviceActions()).toEqual(['file-open'])
    expect(f.heartbeat.capabilities()).toEqual(['shell'])
    expect(f.getAuth).not.toHaveBeenCalled()
    await expect(f.heartbeat.getAuth()).resolves.toEqual({ accessToken: 'owner token' })
    expect(f.heartbeat.heartbeatClient('current')).toBe('identity client')
    expect(f.makeIdentityClient).toHaveBeenCalledExactlyOnceWith('current')
    f.heartbeat.warn('heartbeat failed')
    expect(f.deviceHeartbeatLogger.warn).toHaveBeenCalledExactlyOnceWith({}, 'heartbeat failed')
  })

  it('leaves desktop naming to the runtime and tells only live windows when identity resolves', () => {
    const f = setup(false)
    expect(f.heartbeat.label).toBeUndefined()
    expect(f.serverDeviceLabel).not.toHaveBeenCalled()
    expect(f.localDeviceId).toBe(f.resolve)
    const [identity, announce] = f.announceLocalDeviceIdentity.mock.calls[0]
    expect(identity).toBe(f.resolve)
    announce('device')
    expect(f.liveWindow.webContents.send).toHaveBeenCalledExactlyOnceWith('device:self-identified', 'device')
    expect(f.destroyedWindow.webContents.send).not.toHaveBeenCalled()
    // An IP-like label of its own device is corrected in the main process (no renderer write).
    expect(f.correctIpLikeDeviceLabel).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'device', 'Studio Mac')
  })

  it('answers its own snapshot only once its device runtime runs', () => {
    const f = setup(false)
    const [selfOptions] = f.createDeviceSelfHost.mock.calls[0]
    expect(selfOptions.runtimeReady()).toBe(false)
    f.state.deviceRuntimeHost = {}
    expect(selfOptions.runtimeReady()).toBe(true)
  })
})
