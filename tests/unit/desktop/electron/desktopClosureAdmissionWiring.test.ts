import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { ClosureFailure } from '../../../../apps/desktop/electron/account-closure/receipts'

type Prepare = (sessionId: string, text: string) => Promise<{ text: string; accepted(): Promise<void> }>

function setup(serverMode = false, held = false) {
  const accountId = vi.fn<() => string | null>(() => 'account')
  const isPaused = vi.fn(async (_owner: string) => false)
  const setSessionAdmissionPreparation = vi.fn<(prepare: Prepare) => void>()
  const globals = {
    SERVER_MODE: serverMode,
    ACCOUNT_HELD: held,
    desktopClosureBootReady: false,
    desktopClosureHost: () => ({ isPaused }),
    accountId,
    ClosureFailure,
    emdash: { setSessionAdmissionPreparation },
  }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/account-closure-host.ts', import.meta.url), 'utf8')
  const helperStart = helper.indexOf('export function createDesktopSessionAdmission(')
  const helperEnd = helper.indexOf('\n}\n', helperStart)
  if (helperStart < 0 || helperEnd < 0) throw new Error('Missing desktop closure admission helper')
  const helperJs = ts.transpileModule(helper.slice(helperStart, helperEnd + 2), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const createDesktopSessionAdmission = runInNewContext(`${helperJs}\nexports.createDesktopSessionAdmission`, {
    exports: {}, ClosureFailure,
  })
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    emdash.setSessionAdmissionPreparation(')
  // The wiring is the one call statement: it ends where its argument object closes.
  const close = '\n    }))\n'
  const end = source.indexOf(close, start)
  if (start < 0 || end < 0) throw new Error('Missing desktop closure admission wiring')
  runInNewContext(source.slice(start, end + close.length), Object.assign(globals, { createDesktopSessionAdmission, state: globals }))
  const prepare = setSessionAdmissionPreparation.mock.calls[0]?.[0]
  if (!prepare) throw new Error('Missing desktop closure admission hook')
  return { globals, prepare, accountId, isPaused }
}

describe('desktop session admission during account closure', () => {
  it('fails before checking closure state when the desktop owner is absent or boot is pending', async () => {
    const f = setup()
    await expect(f.prepare('session', 'prompt')).rejects.toThrow(ClosureFailure)
    expect(f.isPaused).not.toHaveBeenCalled()
    f.globals.desktopClosureBootReady = true
    f.accountId.mockReturnValueOnce(null)
    await expect(f.prepare('session', 'prompt')).rejects.toThrow(ClosureFailure)
    expect(f.isPaused).not.toHaveBeenCalled()
  })

  it('checks the live account and preserves prompt text for an eligible desktop account', async () => {
    const f = setup()
    f.globals.desktopClosureBootReady = true
    f.isPaused.mockResolvedValueOnce(true)
    await expect(f.prepare('session', 'prompt')).rejects.toThrow('closure_not_prepared')
    f.accountId.mockReturnValueOnce('next-account')
    const prepared = await f.prepare('session', 'next prompt')
    expect(f.isPaused.mock.calls).toEqual([['account'], ['next-account']])
    expect(prepared.text).toBe('next prompt')
    await expect(prepared.accepted()).resolves.toBeUndefined()
  })

  it('admits nothing in the process of an account its closure holds', async () => {
    const f = setup(true, true)
    await expect(f.prepare('session', 'prompt')).rejects.toThrow('closure_not_prepared')
  })

  it('leaves server admission independent of the renderer account and desktop closure readiness', async () => {
    const f = setup(true)
    const prepared = await f.prepare('session', 'server prompt')
    expect(prepared.text).toBe('server prompt')
    expect(f.accountId).not.toHaveBeenCalled()
    expect(f.isPaused).not.toHaveBeenCalled()
  })
})
