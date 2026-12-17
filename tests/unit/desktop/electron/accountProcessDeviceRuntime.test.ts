import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

// @@@account-processes: with account processes on, each account's process is its device; the window runs no device
// runtime, so no two processes write one device row.
describe('device runtime with account processes on', () => {
  it('is not started by the window', () => {
    const source = readFileSync(new URL('../../../../apps/desktop/electron/device-runtime-start.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
    const modules = new Proxy({}, { get: () => vi.fn() })
    const createDeviceRuntimeStarter = runInNewContext(`${outputText}\nexports.createDeviceRuntimeStarter`, { exports: {}, require: () => modules, process })
    const touched: string[] = []
    const deps = new Proxy({ accountProcessesOwnDevice: true } as Record<string, unknown>, {
      get: (known, name: string) => { if (name in known) return known[name]; touched.push(name); return vi.fn() },
    })
    createDeviceRuntimeStarter(() => deps)()
    expect(touched).toEqual([])
  })
})
