import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const logger = { warn: vi.fn() }
  const createLogger = vi.fn(() => logger)
  const holdSessionStarts = vi.fn()
  const globals = {
    isQuitting: false,
    emdashBridge: { beginSessionLifeHostQuit: holdSessionStarts } as { beginSessionLifeHostQuit: () => void } | null,
    createLogger,
  }
  const file = new URL('../../../../apps/desktop/electron/desktop-exit-lifecycle.ts', import.meta.url)
  const source = ts.createSourceFile('desktop-exit-lifecycle.ts', readFileSync(file, 'utf8'), ts.ScriptTarget.ESNext, true)
  const factory = source.statements.find(statement =>
    ts.isFunctionDeclaration(statement) && statement.name?.text === 'createDesktopQuitIntent')
  if (!factory) throw new Error('Missing desktop quit intent factory')
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-owned-shutdown.ts', import.meta.url), 'utf8')
  const helperStart = helper.indexOf('export function holdSessionStartsForDesktopQuit(')
  if (helperStart < 0) throw new Error('Missing desktop quit session hold')
  const helperJs = ts.transpileModule(helper.slice(helperStart), config).outputText
  const holdSessionStartsForDesktopQuit = runInNewContext(`${helperJs}\nexports.holdSessionStartsForDesktopQuit`, {
    exports: {}, createLogger,
  })
  const { outputText } = ts.transpileModule(`${factory.getText(source)}
createDesktopQuitIntent((value) => { isQuitting = value }, () => emdashBridge)`, config)
  const noteQuitIntent = runInNewContext(outputText, Object.assign(globals, {
    exports: {}, holdSessionStartsForDesktopQuit,
  })) as () => void
  return { noteQuitIntent, globals, createLogger, holdSessionStarts, logger }
}

describe('desktop quit intent', () => {
  it('sets quit intent before it holds session starts', () => {
    const f = setup()
    f.holdSessionStarts.mockImplementationOnce(() => { expect(f.globals.isQuitting).toBe(true) })
    f.noteQuitIntent()
    expect(f.holdSessionStarts).toHaveBeenCalledOnce()
    expect(f.logger.warn).not.toHaveBeenCalled()
  })

  it('keeps quit intent when the session bridge is absent or refuses the hold', () => {
    const f = setup()
    const bridge = f.globals.emdashBridge
    f.globals.emdashBridge = null
    f.noteQuitIntent()
    expect(f.globals.isQuitting).toBe(true)
    expect(f.holdSessionStarts).not.toHaveBeenCalled()
    f.globals.emdashBridge = bridge
    const error = new Error('bridge refused the hold')
    f.holdSessionStarts.mockImplementationOnce(() => { throw error })
    expect(f.noteQuitIntent).not.toThrow()
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('shutdown')
    expect(f.logger.warn).toHaveBeenCalledExactlyOnceWith({ err: error }, 'session starts could not be held for the quit')
  })
})
