import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { screenOf } from '../../../../apps/desktop/shared/device-kind'

/** `accountProcess`: this is the process of an account of the desktop, not its window. */
function setup({ accountProcess = false } = {}) {
  type Runtime = { onCapabilityChanged: (listener: () => void) => void }
  let readRuntime: () => Runtime | null = () => null
  const runtime = {
    onCapabilityChanged: vi.fn((_listener: () => void) => expect(readRuntime()).toBeNull()),
  }
  const createDeviceActionsRuntime = vi.fn((_input: object) => runtime)
  const createAccountDeviceActionsRuntime = vi.fn((_input: object) => runtime)
  const kind = { is: 'desktop' }
  const notifyHostInfoChanged = vi.fn()
  const globals = {
    app: { getPath: vi.fn(() => '/profile'), getAppPath: vi.fn(() => '/app') },
    createDeviceActionsRuntime,
    createAccountDeviceActionsRuntime,
    deviceKind: () => kind.is,
    screenOf: () => screenOf({ ...globals.process.env, GUGU_DEVICE_KIND: kind.is }),
    nativeComponentsDir: vi.fn(),
    createLogger: vi.fn(),
    process: { platform: 'linux', env: accountProcess ? { GUGU_SERVER_MODE: '1' } : {} },
  }
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  const host = readFileSync(new URL('../../../../apps/desktop/electron/device-actions-runtime-host.ts', import.meta.url), 'utf8')
  const hostExports: Record<string, unknown> = {}
  runInNewContext(ts.transpileModule(host, { compilerOptions }).outputText, {
    exports: hostExports, require: () => globals, process: globals.process,
  })

  const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const from = main.indexOf('const { deviceActionsRuntime, windowDeviceActions, deviceActionsRuntimeInstance }')
  const to = main.indexOf('const claimFreeCreditsForOwner', from)
  if (from < 0 || to < 0) throw new Error('Missing device actions runtime wiring')
  const { outputText } = ts.transpileModule(main.slice(from, to), { compilerOptions })
  const getRuntime: () => Runtime = runInNewContext(outputText + '\ndeviceActionsRuntime', {
    ...hostExports,
    installResourceMonitorHost: (read: () => Runtime | null) => { readRuntime = read },
    state: { deviceRuntimeHost: { notifyHostInfoChanged } },
  })
  return { createDeviceActionsRuntime, createAccountDeviceActionsRuntime, kind, getRuntime, peek: () => readRuntime(), runtime, notifyHostInfoChanged }
}

describe('desktop device actions runtime wiring', () => {
  it('only builds on demand and stores the instance after attaching its listener', () => {
    const f = setup()
    expect(f.peek()).toBeNull()
    expect(f.createDeviceActionsRuntime).not.toHaveBeenCalled()
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.peek()).toBe(f.runtime)
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.createDeviceActionsRuntime).toHaveBeenCalledTimes(1)
    expect(f.runtime.onCapabilityChanged).toHaveBeenCalledTimes(1)
    f.runtime.onCapabilityChanged.mock.calls[0][0]()
    expect(f.notifyHostInfoChanged).toHaveBeenCalledTimes(1)
  })

  it('leaves the cache empty after a failed build so the next request can retry', () => {
    const f = setup()
    f.createDeviceActionsRuntime.mockImplementationOnce(() => { throw new Error('build failed') })
    expect(f.getRuntime).toThrow('build failed')
    expect(f.peek()).toBeNull()
    expect(f.getRuntime()).toBe(f.runtime)
    expect(f.createDeviceActionsRuntime).toHaveBeenCalledTimes(2)
  })

  it('an account process of the desktop asks its window; the window and a Gugu server do it themselves', () => {
    const account = setup({ accountProcess: true })
    account.getRuntime()
    expect(account.createAccountDeviceActionsRuntime).toHaveBeenCalledTimes(1)
    expect(account.createDeviceActionsRuntime).not.toHaveBeenCalled()
    for (const [kind, serverMode] of [['desktop', false], ['server', true]] as const) {
      const f = setup()
      f.kind.is = kind
      f.getRuntime()
      expect(f.createDeviceActionsRuntime).toHaveBeenCalledWith(expect.objectContaining({ serverMode }))
      expect(f.createAccountDeviceActionsRuntime).not.toHaveBeenCalled()
    }
  })
})
