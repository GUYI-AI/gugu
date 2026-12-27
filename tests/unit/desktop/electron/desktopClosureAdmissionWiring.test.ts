import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { ClosureFailure } from '../../../../apps/desktop/electron/account-closure/receipts'

type Prepare = (sessionId: string, text: string) => Promise<{ text: string; accepted(): Promise<void> }>

function setup(held: boolean) {
  const setSessionAdmissionPreparation = vi.fn<(prepare: Prepare) => void>()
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
  const wiring = source.split('\n').find(line => line.includes('emdash.setSessionAdmissionPreparation('))
  if (!wiring) throw new Error('Missing desktop closure admission wiring')
  runInNewContext(wiring, { createDesktopSessionAdmission, emdash: { setSessionAdmissionPreparation }, ACCOUNT_HELD: held })
  const prepare = setSessionAdmissionPreparation.mock.calls[0]?.[0]
  if (!prepare) throw new Error('Missing desktop closure admission hook')
  return prepare
}

describe('session admission during account closure', () => {
  it('admits nothing in the process of an account its closure holds', async () => {
    await expect(setup(true)('session', 'prompt')).rejects.toThrow('closure_not_prepared')
  })

  it('admits the prompt unchanged otherwise', async () => {
    const prepared = await setup(false)('session', 'prompt')
    expect(prepared.text).toBe('prompt')
    await expect(prepared.accepted()).resolves.toBeUndefined()
  })
})
