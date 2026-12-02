import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Auth = { userId: string; accessToken: string }
type SelfNumberDeps = { userId: () => string; lookup: (id: string) => Promise<number>; changed: () => void; failed: (error: unknown) => void }

function setup() {
  const readAuth = vi.fn<() => Promise<Auth | null>>(async () => ({ userId: 'owner', accessToken: 'token' }))
  const createSelfGuguNumber = vi.fn((_deps: SelfNumberDeps) => () => undefined)
  const accountId = vi.fn(() => 'owner')
  const resolveGuguIdsForInbox = vi.fn<(_ids: string[], _token: string) => Promise<Map<string, { guguNumber: number }>>>()
    .mockResolvedValue(new Map([['owner', { guguNumber: 140 }]]))
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))
  const tellHostPresentationChanged = vi.fn()
  const globals = {
    createSelfGuguNumber, accountId, readAuth, resolveGuguIdsForInbox,
    createLogger, tellHostPresentationChanged,
  }
  const entry = new URL('../../../../apps/desktop/electron/main.ts', import.meta.url)
  const source = ts.createSourceFile('main.ts', readFileSync(entry, 'utf8'), ts.ScriptTarget.ESNext, true)
  const binding = source.statements.find(statement => ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some(declaration => declaration.name.getText(source) === 'selfGuguNumber'))
  if (!binding) throw new Error('Missing own identity wiring')
  const { outputText } = ts.transpileModule(binding.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/self-gugu-number.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const lookupOwnGuguNumber = runInNewContext(`${helperJs}\nexports.lookupOwnGuguNumber`, { exports: {} })
  runInNewContext(outputText, { ...globals, lookupOwnGuguNumber })
  return { ...globals, error, deps: createSelfGuguNumber.mock.calls[0][0] }
}

describe('own Gugu number lookup', () => {
  it('reads the current account and token on demand', async () => {
    const f = setup()
    expect(f.accountId).not.toHaveBeenCalled()
    expect(f.readAuth).not.toHaveBeenCalled()
    expect(f.deps.userId()).toBe('owner')
    expect(f.deps.changed).toBe(f.tellHostPresentationChanged)
    await expect(f.deps.lookup('owner')).resolves.toBe(140)
    expect(f.readAuth).toHaveBeenCalledTimes(1)
    expect(f.resolveGuguIdsForInbox).toHaveBeenCalledExactlyOnceWith(['owner'], 'token')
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
