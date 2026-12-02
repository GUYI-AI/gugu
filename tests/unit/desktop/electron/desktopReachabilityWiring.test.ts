import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(hasStore = true) {
  const entries = [{ id: 'mapped' }]
  const sshMachineStore = hasStore ? { list: vi.fn(() => entries) } : undefined
  const requireAuth = vi.fn(async () => ({ userId: 'owner' }))
  const findSshMachine = vi.fn<(_rows: unknown, _device: string, _owner: string) => object | null>(() => null)
  const linkMachine = vi.fn<(_id: string) => object | null>(() => null)
  const globals = { sshMachineStore, requireAuth, findSshMachine, tunnelMachines: { linkMachine } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/cross-machine-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const linkReachesDevice = runInNewContext(`${helperJs}\nexports.linkReachesDevice`, {
    exports: {}, require: () => globals,
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/desktop-cross-machine-ports.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const linkReaches: (device: string) => Promise<boolean> = runInNewContext(`${outputText}
exports.createDesktopCrossMachinePorts({
  readReachability: () => ({ requireAuth, findSshMachine, sshMachineStore: () => sshMachineStore, tunnelMachines: () => tunnelMachines }),
}).linkReaches`, {
    ...globals, exports: {}, require: () => ({ linkReachesDevice }),
  })
  return { linkReaches, ...globals, entries, linkMachine }
}

describe('desktop device link routing', () => {
  it('reads the current owner for an SSH mapping and skips the tunnel lookup when mapped', async () => {
    const f = setup()
    f.findSshMachine.mockReturnValueOnce({})
    await expect(f.linkReaches('mapped')).resolves.toBe(true)
    expect(f.findSshMachine).toHaveBeenCalledExactlyOnceWith(f.entries, 'mapped', 'owner')
    expect(f.sshMachineStore!.list.mock.invocationCallOrder[0]).toBeLessThan(f.requireAuth.mock.invocationCallOrder[0])
    expect(f.linkMachine).not.toHaveBeenCalled()
  })

  it('consults the tunnel when unmapped and avoids an owner read without an SSH store', async () => {
    const f = setup()
    f.linkMachine.mockReturnValueOnce({})
    await expect(f.linkReaches('remote')).resolves.toBe(true)
    expect(f.linkMachine).toHaveBeenCalledExactlyOnceWith('remote')
    const withoutSsh = setup(false)
    await expect(withoutSsh.linkReaches('other')).resolves.toBe(false)
    expect(withoutSsh.requireAuth).not.toHaveBeenCalled()
    expect(withoutSsh.linkMachine).toHaveBeenCalledExactlyOnceWith('other')
  })
})
