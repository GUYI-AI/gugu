import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Auth = { userId: string; accessToken: string }
type SelfNumberDeps = { userId: () => string; lookup: (id: string) => Promise<number>; changed: () => void; failed: (error: unknown) => void }

function setup(hasProvider = true) {
  const getAuth = vi.fn<() => Promise<Auth | null>>(async () => ({ userId: 'owner', accessToken: 'token' }))
  const authProvider = hasProvider ? { getAuth } : null
  const desktopAuthProvider = vi.fn(() => ({ getAuth }))
  const createSelfGuguNumber = vi.fn((_deps: SelfNumberDeps) => () => undefined)
  const signedInAccountId = vi.fn(() => 'owner')
  const resolveGuguIdsForInbox = vi.fn<(_ids: string[], _token: string) => Promise<Map<string, { guguNumber: number }>>>()
    .mockResolvedValue(new Map([['owner', { guguNumber: 140 }]]))
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const tellHostPresentationChanged = vi.fn()
  const globals = {
    createSelfGuguNumber, signedInAccountId, authProvider, desktopAuthProvider, resolveGuguIdsForInbox,
    createLogger, tellHostPresentationChanged,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const selfGuguNumber = createSelfGuguNumber(')
  const end = source.indexOf('// @@@close-to-tray-hint', start)
  if (start < 0 || end < 0) throw new Error('Missing own identity wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(outputText, globals)
  return { ...globals, error, getAuth, deps: createSelfGuguNumber.mock.calls[0][0] }
}

describe('own Gugu number lookup', () => {
  it('reads the current account and token and preserves the desktop fallback', async () => {
    const f = setup()
    expect(f.signedInAccountId).not.toHaveBeenCalled()
    expect(f.getAuth).not.toHaveBeenCalled()
    expect(f.deps.userId()).toBe('owner')
    expect(f.deps.changed).toBe(f.tellHostPresentationChanged)
    await expect(f.deps.lookup('owner')).resolves.toBe(140)
    expect(f.desktopAuthProvider).not.toHaveBeenCalled()
    expect(f.resolveGuguIdsForInbox).toHaveBeenCalledExactlyOnceWith(['owner'], 'token')
    const desktop = setup(false)
    await expect(desktop.deps.lookup('owner')).resolves.toBe(140)
    expect(desktop.desktopAuthProvider).toHaveBeenCalledTimes(1)
  })

  it('rejects an account mismatch and reports a missing identity through the original failure hook', async () => {
    const f = setup()
    await expect(f.deps.lookup('other')).rejects.toThrow('the account changed while its 咕咕号 was looked up')
    expect(f.resolveGuguIdsForInbox).not.toHaveBeenCalled()
    f.resolveGuguIdsForInbox.mockResolvedValueOnce(new Map())
    await expect(f.deps.lookup('owner')).rejects.toThrow('no identity row for owner')
    f.deps.failed(new Error('lookup failed'))
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('extensions/self')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ error: 'Error: lookup failed' }, "Looking up the account's own 咕咕号 failed")
  })
})
