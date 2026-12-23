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
  const accountChanged = vi.fn(async () => undefined)
  const state = { pushedHumanAuth: undefined as unknown, humanAuthRevision: 0 }
  let hooks: { mutate: Mutation; set: (auth: unknown) => void } | null = null
  const globals = {
    SERVER_MODE: serverMode, accountProcessHost: accountProcesses ? { accountChanged } : null, desktopClosureReady: boot, desktopClosureHost,
    state, errorSummaryConsent: { identityChanged: vi.fn() },
    runtimeAuthFromSupabaseTokens: vi.fn(), sessionLifeLeaveIfChanging: vi.fn(),
    sessionLifeEnter: vi.fn(), onHumanAuthSessionChanged: vi.fn(),
    createClosureAuthChange: vi.fn(),
    createHumanAuthSessionIpc: (given: { mutate: Mutation; set: (auth: unknown) => void }) => { hooks = given; return given.mutate },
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
  const mutate = runInNewContext(outputText, { ...globals, createDesktopClosureAuthMutation }) as Mutation
  return { boot, mutate, desktopClosureHost, requireAuthWrite, underAuth, operation, hooks: hooks!, accountChanged, state }
}

describe('desktop closure auth mutation', () => {
  // Review (round 3): the account processes follow the window's identity the moment it is set in memory, not once the
  // write to disk is done (a slow write would leave them on the account before).
  it('has the account processes follow the window identity as soon as it is set', () => {
    const f = setup(false, true)
    f.hooks.set({ userId: 'next' })
    expect(f.state.pushedHumanAuth).toEqual({ userId: 'next' })
    expect(f.accountChanged).toHaveBeenCalledOnce()
  })

  // A page reload or the hourly renewal writes the same account again, through `undefined` (runtime-auth-provider.ts write).
  it('does not have them follow the moment between two tokens, but does a sign-out', () => {
    const f = setup(false, true)
    const seen: unknown[] = []
    f.accountChanged.mockImplementation(async () => { seen.push(f.state.pushedHumanAuth) })
    f.hooks.set({ userId: 'a', accessToken: '1' })
    f.hooks.set(undefined)
    f.hooks.set({ userId: 'a', accessToken: '2' })
    f.hooks.set(null)
    expect(seen).toEqual([{ userId: 'a', accessToken: '1' }, { userId: 'a', accessToken: '2' }, null])
  })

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

  // Account closure guards the sessions this process runs: none when the accounts run in their own processes.
  it('puts no closure gate on sign-in changes when the accounts run in their own processes', () => {
    expect(setup(false, true).mutate).toBeUndefined()
  })
})
