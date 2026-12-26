import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(hasStore = true, accountSocket: Record<string, string> = {}) {
  const entries = [{ id: 'mapped' }]
  const sshMachineStore = hasStore ? { list: vi.fn(() => entries) } : undefined
  const requireAuth = vi.fn(async () => ({ userId: 'owner' }))
  const findSshMachine = vi.fn<(_rows: unknown, _device: string, _owner: string) => object | null>(() => null)
  const linkMachine = vi.fn<(_id: string) => object | null>(() => null)
  // With the switch off there is no account process host (null); with it on, its own device has a socket.
  const accountProcessHost = Object.keys(accountSocket).length ? { localAccount: (device: string) => accountSocket[device] ? { accountId: 'owner', socket: accountSocket[device] } : null } : null
  const globals = { sshMachineStore, requireAuth, findSshMachine, accountProcessHost, state: { tunnelMachines: { linkMachine } } }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('function linkReaches(')
  const end = source.indexOf('// The cross-machine requester', start)
  if (start < 0 || end < 0) throw new Error('Missing device link routing')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\nlinkReaches`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/cross-machine-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const linkReachesDevice = runInNewContext(`${helperJs}\nexports.linkReachesDevice`, {
    exports: {}, require: () => globals,
  })
  const linkReaches = runInNewContext(outputText, { ...globals, linkReachesDevice }) as (device: string) => Promise<boolean>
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

  it('reaches the signed-in account\'s own process over its local link, without an SSH or tunnel lookup', async () => {
    const f = setup(true, { 'account-device': '/run/acct.sock' })
    await expect(f.linkReaches('account-device')).resolves.toBe(true)
    expect(f.requireAuth).not.toHaveBeenCalled()
    expect(f.linkMachine).not.toHaveBeenCalled()
    await expect(f.linkReaches('remote')).resolves.toBe(false)
    expect(f.linkMachine).toHaveBeenCalledExactlyOnceWith('remote')
  })
})
