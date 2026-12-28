import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(held = false) {
  const signIn = vi.fn(async () => undefined)
  const loadEmdashBridge = vi.fn(() => ({ sessionLife: () => ({ signIn }) }))
  const readAuth = vi.fn(async () => ({ userId: 'from-boot' }))
  const boot = Promise.withResolvers<void>()
  const error = vi.fn()
  const globals = {
    loadEmdashBridge, readAuth, ACCOUNT_HELD: held, state: { sessionLifeBooted: false }, emdashBoot: boot.promise,
    createLogger: () => ({ error }),
  }
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-session-life-host.ts', import.meta.url), 'utf8')
  const helperJs = ts.transpileModule(helper, config).outputText
  const createDesktopSessionLifeHost = runInNewContext(`${helperJs}\nexports.createDesktopSessionLifeHost`, {
    exports: {}, require: () => globals,
  })

  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const { bootedSessionLife, watchSessionLifeBoot }')
  const end = source.indexOf('\n})', start)
  const ready = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const watchStart = ready.indexOf('    watchSessionLifeBoot(emdashBoot)')
  const watchEnd = ready.indexOf('\n', watchStart)
  if (start < 0 || end < 0 || watchStart < 0 || watchEnd < 0) throw new Error('Missing desktop session-life auth wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end + 3)}\n${ready.slice(watchStart, watchEnd)}`, config)
  runInNewContext(outputText, Object.assign(globals, { createDesktopSessionLifeHost }))
  return { globals, signIn, readAuth, boot, error }
}

describe('session-life sign-in at boot', () => {
  it('signs nobody in where the window said the account is held by its closure', async () => {
    const f = setup(true)
    f.boot.resolve()
    await vi.waitFor(() => expect(f.readAuth).toHaveBeenCalledOnce())
    await Promise.resolve()
    expect(f.signIn).not.toHaveBeenCalled()
  })

  it('marks the session backend booted before reading the account used for initial sign-in', async () => {
    const f = setup()
    expect(f.readAuth).not.toHaveBeenCalled()
    f.readAuth.mockImplementationOnce(async () => {
      expect(f.globals.state.sessionLifeBooted).toBe(true)
      return { userId: 'fresh' }
    })
    f.boot.resolve()
    await vi.waitFor(() => expect(f.signIn).toHaveBeenCalledExactlyOnceWith('fresh'))
  })

  it('reports backend boot rejection before trying to read auth', async () => {
    const f = setup()
    f.boot.reject(new Error('offline'))
    await vi.waitFor(() => expect(f.error).toHaveBeenCalledExactlyOnceWith({ error: 'Error: offline' }, 'session-life could not sign in at boot'))
    expect(f.globals.state.sessionLifeBooted).toBe(false)
    expect(f.readAuth).not.toHaveBeenCalled()
  })
})
