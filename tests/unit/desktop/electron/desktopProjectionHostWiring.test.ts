import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const getAuth = vi.fn(async () => ({ userId: 'owner', accessToken: 'current' }))
  const deviceRuntimeHost = { getRuntimeLease: vi.fn(() => 'lease') }
  const captureSessionpageProjectionViewer = vi.fn(async (_id: number) => 'capture')
  const loadEmdashBridge = vi.fn<() => { captureSessionpageProjectionViewer: typeof captureSessionpageProjectionViewer } | null>()
    .mockReturnValue({ captureSessionpageProjectionViewer })
  const createProjectionDeviceRuntime = vi.fn((ports: {
    auth: () => Promise<unknown>; runtime: () => string | null; resources: () => string
    capturePage: (id: number) => unknown
    openPipe: (device: string, asker: string, handlers: object, signal: AbortSignal) => unknown
  }) => ports)
  const globals = {
    desktopAuthProvider: () => ({ getAuth }), deviceRuntimeHost, loadEmdashBridge,
    captureSessionpageProjectionViewer, createProjectionDeviceRuntime,
    createElectronRealtimeClient: vi.fn(), openProjectionDevicePipe: vi.fn((_ports: { auth: () => Promise<unknown> }, ..._args: unknown[]) => 'pipe'),
    createLogger: () => ({ warn: vi.fn() }),
    process: { resourcesPath: '/app-resources' },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const projectionDeviceRuntime =')
  const end = source.indexOf('if (SERVER_MODE)', start)
  if (start < 0 || end < 0) throw new Error('Missing projection runtime wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-projection-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopProjectionHost = runInNewContext(`${helperJs}\nexports.createDesktopProjectionHost`, {
    process: globals.process, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, createDesktopProjectionHost })
  const [ports] = createProjectionDeviceRuntime.mock.calls[0]
  return { ...globals, ports, getAuth }
}

describe('desktop projection host wiring', () => {
  it('reads current auth and captures only through the session bridge', async () => {
    const f = setup()
    expect(await f.ports.auth()).toEqual({ userId: 'owner', accessToken: 'current' })
    expect(f.ports.runtime()).toBe('lease')
    expect(f.ports.resources()).toBe('/app-resources')
    expect(await f.ports.capturePage(7)).toBe('capture')
    expect(f.captureSessionpageProjectionViewer).toHaveBeenCalledExactlyOnceWith(7)
    f.loadEmdashBridge.mockReturnValue(null)
    expect(() => f.ports.capturePage(7)).toThrow('任务页桥未加载')
  })

  it('opens the pipe with the same native token reader and the realtime client factory', async () => {
    const f = setup()
    const handlers = {}
    const signal = new AbortController().signal
    expect(f.ports.openPipe('device', 'asker', handlers, signal)).toBe('pipe')
    expect(f.openProjectionDevicePipe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      createClient: f.createElectronRealtimeClient, auth: expect.any(Function),
    }), 'device', 'asker', handlers, signal)
    f.getAuth.mockResolvedValueOnce({ userId: 'owner', accessToken: 'rotated' })
    expect(await f.openProjectionDevicePipe.mock.calls[0][0].auth()).toEqual({ userId: 'owner', accessToken: 'rotated' })
  })
})
