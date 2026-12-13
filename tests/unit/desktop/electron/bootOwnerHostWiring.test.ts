import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type OwnerAnswer = { decided?: boolean; userId?: string | null } | null

function setup() {
  const signedInUserId = vi.fn<() => string | null>(() => 'owner')
  const invokeRendererAuth = vi.fn<(_event: string, _request: object) => Promise<OwnerAnswer>>(async () => null)
  const resolveBootOwner = vi.fn(async (ask: (ms: number) => Promise<OwnerAnswer>, _budget: number) => ask(700))
  let server = false
  const globals = { resolveBootOwner, invokeRendererAuth, get serverAuth() { return server ? { signedInUserId } : null } }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const bootOwnerWithin =')
  const end = source.indexOf('    const sessionMessageRouter =', start)
  if (start < 0 || end < 0) throw new Error('Missing boot owner wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/boot-owner.ts', import.meta.url), 'utf8')
  const factoryStart = helper.indexOf('export function createBootOwnerReader(')
  if (factoryStart < 0) throw new Error('Missing boot owner factory')
  const config = {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }
  const factoryJs = ts.transpileModule(helper.slice(factoryStart), config).outputText
  const createBootOwnerReader = runInNewContext(`${factoryJs}\nexports.createBootOwnerReader`, { exports: {}, resolveBootOwner })
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\nbootOwnerWithin`, config)
  const read = runInNewContext(outputText, Object.assign(globals, { createBootOwnerReader, state: globals })) as (budget: number) => Promise<OwnerAnswer>
  return { ...globals, read, signedInUserId, startServer: () => { server = true } }
}

describe('boot owner source wiring', () => {
  it('uses a live server identity as an authoritative answer, including a signed-out server', async () => {
    const f = setup()
    f.startServer()
    await expect(f.read(1_000)).resolves.toEqual({ decided: true, userId: 'owner' })
    f.signedInUserId.mockReturnValueOnce(null)
    await expect(f.read(1_000)).resolves.toEqual({ decided: true, userId: null })
    expect(f.invokeRendererAuth).not.toHaveBeenCalled()
  })

  it('passes the caller budget and each shorter renderer wait through unchanged', async () => {
    const f = setup()
    expect(f.invokeRendererAuth).not.toHaveBeenCalled()
    const unknown = { decided: false }
    f.invokeRendererAuth.mockResolvedValueOnce(unknown)
    await expect(f.read(5_000)).resolves.toBe(unknown)
    expect(f.resolveBootOwner).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 5_000)
    expect(f.invokeRendererAuth).toHaveBeenCalledExactlyOnceWith('getSessionOwner', { waitMs: 700 })
  })
})
