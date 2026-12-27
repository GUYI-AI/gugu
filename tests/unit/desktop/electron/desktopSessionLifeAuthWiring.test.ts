import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(serverMode = false, held = false) {
  const signIn = vi.fn(async () => undefined)
  const signOut = vi.fn(async () => undefined)
  const loadEmdashBridge = vi.fn(() => ({ sessionLife: () => ({ signIn, signOut }) }))
  const isPaused = vi.fn(async (_account: string) => false)
  const accountId = vi.fn<() => string | null>(() => 'current')
  const readAuth = vi.fn(async () => ({ userId: 'from-boot' }))
  const boot = Promise.withResolvers<void>()
  const error = vi.fn()
  const globals = {
    loadEmdashBridge, accountId, readAuth, desktopClosureHost: () => ({ isPaused }),
    SERVER_MODE: serverMode, ACCOUNT_HELD: held, state: { sessionLifeBooted: false }, emdashBoot: boot.promise,
    createLogger: () => ({ error }),
  }
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-session-life-host.ts', import.meta.url), 'utf8')
  const helperJs = ts.transpileModule(helper, config).outputText
  const createDesktopSessionLifeHost = runInNewContext(`${helperJs}\nexports.createDesktopSessionLifeHost`, {
    exports: {}, require: () => globals,
  })

  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const {\n  bootedSessionLife, sessionLifeLeaveIfChanging,')
  const end = source.indexOf('\n})', start)
  const ready = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const watchStart = ready.indexOf('    watchSessionLifeBoot(emdashBoot)')
  const watchEnd = ready.indexOf('\n', watchStart)
  if (start < 0 || end < 0 || watchStart < 0 || watchEnd < 0) throw new Error('Missing desktop session-life auth wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end + 3)}\n${ready.slice(watchStart, watchEnd)}\n;({ sessionLifeLeaveIfChanging, sessionLifeEnter })`, config)
  const sessionLife = runInNewContext(outputText, Object.assign(globals, { createDesktopSessionLifeHost })) as {
    sessionLifeLeaveIfChanging(nextUserId: string | null): Promise<void>
    sessionLifeEnter(): Promise<void>
  }
  return { ...sessionLife, globals, signIn, signOut, isPaused, accountId, readAuth, boot, error }
}

describe('desktop session-life account transitions', () => {
  it('signs out the previous account after boot only when identity is changing', async () => {
    const f = setup()
    await f.sessionLifeLeaveIfChanging('next')
    f.globals.state.sessionLifeBooted = true
    await f.sessionLifeLeaveIfChanging('current')
    f.accountId.mockReturnValueOnce(null)
    await f.sessionLifeLeaveIfChanging('next')
    expect(f.signOut).not.toHaveBeenCalled()
    await f.sessionLifeLeaveIfChanging('next')
    expect(f.signOut).toHaveBeenCalledOnce()
  })

  it('checks desktop closure status, while server entry works without the desktop gate', async () => {
    const f = setup()
    await f.sessionLifeEnter()
    expect(f.isPaused).not.toHaveBeenCalled()
    f.globals.state.sessionLifeBooted = true
    f.isPaused.mockResolvedValueOnce(true)
    await f.sessionLifeEnter()
    expect(f.signIn).not.toHaveBeenCalled()
    f.accountId.mockReturnValueOnce('next')
    await f.sessionLifeEnter()
    expect(f.signIn).toHaveBeenCalledExactlyOnceWith('next')

    const server = setup(true)
    server.globals.state.sessionLifeBooted = true
    await server.sessionLifeEnter()
    expect(server.isPaused).not.toHaveBeenCalled()
    expect(server.signIn).toHaveBeenCalledExactlyOnceWith('current')
  })

  it('signs nobody in where the window said the account is held by its closure', async () => {
    const f = setup(true, true)
    f.globals.state.sessionLifeBooted = true
    await f.sessionLifeEnter()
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
    expect(f.isPaused).toHaveBeenCalledExactlyOnceWith('fresh')
    expect(f.accountId).not.toHaveBeenCalled()
  })

  it('reports backend boot rejection before trying to read auth', async () => {
    const f = setup()
    f.boot.reject(new Error('offline'))
    await vi.waitFor(() => expect(f.error).toHaveBeenCalledExactlyOnceWith({ error: 'Error: offline' }, 'session-life could not sign in at boot'))
    expect(f.globals.state.sessionLifeBooted).toBe(false)
    expect(f.readAuth).not.toHaveBeenCalled()
  })
})
