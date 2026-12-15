import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const killAccountTmuxServer = vi.fn()
  const warn = vi.fn()
  const createLogger = vi.fn(() => ({ warn }))
  const process = { pid: 77, kill: vi.fn(), env: { GUGU_SERVER_ACCOUNT: 'account' } }
  const setTimeout = vi.fn((_fn: () => void, _delay: number) => {})
  const stopAccountProcess = vi.fn()
  const globals = { killAccountTmuxServer, createLogger, process, setTimeout, stopAccountProcess }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const startDeviceRuntimeWhenRendererReady = createDeviceRuntimeStarter(')
  const end = source.indexOf('const { localCapabilitiesOnce', start)
  expect(source.slice(start, end)).toMatch(/^\s+serverDeviceRemovedHandler,$/m)
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/server/desktop-server-boot.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const handler = runInNewContext(`${outputText}\nexports.serverDeviceRemovedHandler`, {
    ...globals, exports: {}, require: () => globals,
  }) as
    (auth: { revokeAndSignOut: () => Promise<void> }) => (reason: string) => void
  return { ...globals, handler, warn }
}

describe('server device removal', () => {
  it('waits for revocation, stops this account’s tmux server, then stops the process through its own stop, never a signal to itself', async () => {
    const f = setup()
    const revoked = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<void>()
    const revokeAndSignOut = vi.fn(() => revoked.promise)
    f.killAccountTmuxServer.mockReturnValueOnce(stopped.promise)
    f.handler({ revokeAndSignOut })('removed')
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('server/auth')
    expect(f.warn).toHaveBeenCalledExactlyOnceWith({ message: 'removed' }, expect.stringContaining('退出这个账号的登录'))
    expect(f.warn.mock.invocationCallOrder[0]).toBeLessThan(revokeAndSignOut.mock.invocationCallOrder[0])
    expect(f.killAccountTmuxServer).not.toHaveBeenCalled()
    revoked.resolve()
    await vi.waitFor(() => expect(f.killAccountTmuxServer).toHaveBeenCalledExactlyOnceWith(f.process.env))
    expect(f.setTimeout).not.toHaveBeenCalled()
    stopped.resolve()
    await vi.waitFor(() => expect(f.setTimeout).toHaveBeenCalledTimes(1))
    const [terminate, delay] = f.setTimeout.mock.calls[0]
    expect(delay).toBe(500)
    expect(f.stopAccountProcess).not.toHaveBeenCalled()
    terminate()
    expect(f.stopAccountProcess).toHaveBeenCalledOnce()
    expect(f.process.kill).not.toHaveBeenCalled()
  })
})
