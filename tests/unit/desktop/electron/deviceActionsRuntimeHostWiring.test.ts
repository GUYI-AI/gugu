import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  type Runtime = { onGrantsChanged: (listener: () => void) => void }
  let readRuntime: () => Runtime | null = () => null
  const runtime = {
    onGrantsChanged: vi.fn((_listener: () => void) => expect(readRuntime()).toBeNull()),
  }
  const createDeviceActionsRuntime = vi.fn(() => runtime)
  const notifyHostInfoChanged = vi.fn()
  const factsChanged = vi.fn()
  const machineChanges = { on: vi.fn((_event: string, _listener: () => void) => {}) }
  const globals = {
    app: { getPath: vi.fn(() => '/profile'), getAppPath: vi.fn(() => '/app') },
    createDeviceActionsRuntime,
    nativeComponentsDir: vi.fn(),
    createLogger: vi.fn(),
    process: { platform: 'linux' },
  }
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  const host = readFileSync(new URL('../../../../apps/desktop/electron/device-actions-runtime-host.ts', import.meta.url), 'utf8')
  const hostExports: Record<string, unknown> = {}
  runInNewContext(ts.transpileModule(host, { compilerOptions }).outputText, {
    exports: hostExports, require: () => globals, process: globals.process,
  })

  const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('const { deviceActionsRuntime, deviceActionsRuntimeInstance }')
  const to = main.indexOf('const claimFreeCreditsForOwner', from)
  if (from < 0 || to < 0) throw new Error('Missing device actions runtime wiring')
  const { outputText } = ts.transpileModule(main.slice(from, to), { compilerOptions })
  const getRuntime: () => Runtime = runInNewContext(outputText + '\ndeviceActionsRuntime', {
    ...hostExports, accountProcessHost: { factsChanged }, machineChanges,
    installResourceMonitorHost: (read: () => Runtime | null) => { readRuntime = read },
    state: { deviceRuntimeHost: { notifyHostInfoChanged } },
    SERVER_MODE: false,
  })
  return { machineChanges, factsChanged, createDeviceActionsRuntime, getRuntime, peek: () => readRuntime(), runtime, notifyHostInfoChanged }
}

describe('desktop device actions runtime wiring', () => {
  it('only builds on demand and stores the instance after attaching its grants listener', () => {
    const f = setup()
    expect(f.peek()).toBeNull()
    expect(f.createDeviceActionsRuntime).not.toHaveBeenCalled()
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.peek()).toBe(f.runtime)
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.createDeviceActionsRuntime).toHaveBeenCalledTimes(1)
    expect(f.runtime.onGrantsChanged).toHaveBeenCalledTimes(1)
    f.runtime.onGrantsChanged.mock.calls[0][0]()
    expect(f.factsChanged).toHaveBeenCalledOnce()
    expect(f.notifyHostInfoChanged).toHaveBeenCalledTimes(1)
    expect(f.machineChanges.on.mock.calls[0][0]).toBe('facts')
    f.machineChanges.on.mock.calls[0][1]()
    expect(f.notifyHostInfoChanged).toHaveBeenCalledTimes(2)
  })

  it('leaves the cache empty after a failed build so the next request can retry', () => {
    const f = setup()
    f.createDeviceActionsRuntime.mockImplementationOnce(() => { throw new Error('build failed') })
    expect(f.getRuntime).toThrow('build failed')
    expect(f.peek()).toBeNull()
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.createDeviceActionsRuntime).toHaveBeenCalledTimes(2)
  })
})
