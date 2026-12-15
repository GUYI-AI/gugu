import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Mutation = <T>(owner: string | null, operation: () => Promise<T>) => Promise<T>

function setup(serverMode = false, accountProcesses = false) {
  const boot = Promise.withResolvers<void>()
  const requireAuthWrite = vi.fn(async (_owner: string) => {})
  const underAuth = vi.fn(async (operation: () => Promise<unknown>) => operation())
  const desktopClosureHost = vi.fn(() => ({ requireAuthWrite, underAuth }))
  const operation = vi.fn(async () => 'written')
  const globals = {
    SERVER_MODE: serverMode, accountProcessHost: accountProcesses ? { leave: vi.fn() } : null, desktopClosureReady: boot, desktopClosureHost,
    runtimeAuthFromSupabaseTokens: vi.fn(), sessionLifeLeaveIfChanging: vi.fn(),
    sessionLifeEnter: vi.fn(), onHumanAuthSessionChanged: vi.fn(),
    createClosureAuthChange: vi.fn(),
    createHumanAuthSessionIpc: (hooks: { mutate: Mutation }) => hooks,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const humanAuthSessionIpc = createHumanAuthSessionIpc(')
  const end = source.indexOf('\n})', start)
  if (start < 0 || end < 0) throw new Error('Missing desktop closure auth mutation')
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/account-closure-host.ts', import.meta.url), 'utf8')
  const helperStart = helper.indexOf('export function createDesktopClosureAuthMutation(')
  if (helperStart < 0) throw new Error('Missing desktop closure mutation helper')
  const helperJs = ts.transpileModule(helper.slice(helperStart), config).outputText
  const createDesktopClosureAuthMutation = runInNewContext(`${helperJs}\nexports.createDesktopClosureAuthMutation`, { exports: {} })
  const { outputText } = ts.transpileModule(`${source.slice(start, end + 3)}\nhumanAuthSessionIpc`, config)
  const hooks = runInNewContext(outputText, { ...globals, createDesktopClosureAuthMutation }) as { mutate: Mutation }
  return { boot, hooks, mutate: hooks.mutate, desktopClosureHost, requireAuthWrite, underAuth, operation }
}

describe('desktop closure auth mutation', () => {
  it('enters the desktop fence after boot and verifies the next owner before writing', async () => {
    const f = setup()
    const result = f.mutate('next', f.operation)
    expect(f.desktopClosureHost).not.toHaveBeenCalled()
    expect(f.operation).not.toHaveBeenCalled()
    f.boot.resolve()
    await expect(result).resolves.toBe('written')
    expect(f.requireAuthWrite).toHaveBeenCalledExactlyOnceWith('next')
    expect(f.underAuth.mock.invocationCallOrder[0]).toBeLessThan(f.requireAuthWrite.mock.invocationCallOrder[0])
    expect(f.requireAuthWrite.mock.invocationCallOrder[0]).toBeLessThan(f.operation.mock.invocationCallOrder[0])
  })

  it('propagates a blocked desktop write and fences a sign-out without checking a next owner', async () => {
    const f = setup()
    f.boot.resolve()
    const error = new Error('account closure in progress')
    f.requireAuthWrite.mockRejectedValueOnce(error)
    await expect(f.mutate('next', f.operation)).rejects.toBe(error)
    expect(f.operation).not.toHaveBeenCalled()
    await expect(f.mutate(null, f.operation)).resolves.toBe('written')
    expect(f.underAuth).toHaveBeenCalledTimes(2)
    expect(f.requireAuthWrite).toHaveBeenCalledOnce()
  })

  it('uses no desktop boot gate on a server', async () => {
    const f = setup(true)
    await expect(f.mutate('next', f.operation)).resolves.toBe('written')
    expect(f.desktopClosureHost).not.toHaveBeenCalled()
  })

  it('keeps the identity fence when account processes own the sessions', async () => {
    const f = setup(false, true)
    expect(f.hooks).toMatchObject({ enter: undefined, leaveIfChanging: expect.any(Function), prepareChange: undefined })
    f.boot.resolve()
    await f.mutate('owner', f.operation)
    expect(f.requireAuthWrite).toHaveBeenCalledExactlyOnceWith('owner')
  })
})
