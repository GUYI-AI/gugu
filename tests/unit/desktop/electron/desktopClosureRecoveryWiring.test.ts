import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(serverMode = false) {
  const discover = vi.fn(async () => ({ phase: 'pending', handle: 'saved-closure' }))
  const recover = vi.fn(async () => undefined)
  const send = vi.fn()
  const desktopClosureV2Host = vi.fn(async () => ({ discover, recover }))
  const createLogger = vi.fn(() => ({ warn: vi.fn() }))
  const globals = {
    SERVER_MODE: serverMode,
    state: {
      desktopClosureBootReady: false, pushedHumanAuth: undefined as undefined | null,
      mainWindow: { isDestroyed: () => false, webContents: { send } },
    },
    desktopClosureV2Host,
  }
  const config = { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/account-closure-host.ts', import.meta.url), 'utf8')
  const helperStart = helper.indexOf('export function createAccountClosureV2Recovery(')
  const helperEnd = helper.indexOf('\n}\n', helperStart)
  if (helperStart < 0 || helperEnd < 0) throw new Error('Missing desktop closure recovery helper')
  const helperJs = ts.transpileModule(helper.slice(helperStart, helperEnd + 2), config).outputText
  const createAccountClosureV2Recovery = runInNewContext(`${helperJs}\nexports.createAccountClosureV2Recovery`, { exports: {}, createLogger })

  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const resumeAccountClosureV2 = createAccountClosureV2Recovery(')
  const end = source.indexOf('\n})', start)
  if (start < 0 || end < 0) throw new Error('Missing desktop closure recovery wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end + 3)}\nresumeAccountClosureV2`, config)
  const resume = runInNewContext(outputText, Object.assign(globals, { createAccountClosureV2Recovery })) as () => void
  return { globals, resume, desktopClosureV2Host, discover, recover, send }
}

describe('desktop closure recovery wiring', () => {
  it('waits for desktop boot and the first renderer account answer', async () => {
    const f = setup()
    f.resume()
    f.globals.state.desktopClosureBootReady = true
    f.resume()
    expect(f.desktopClosureV2Host).not.toHaveBeenCalled()
    f.globals.state.pushedHumanAuth = null
    f.resume()
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledExactlyOnceWith('account-closure:v2-changed'))
    expect(f.recover).toHaveBeenCalledExactlyOnceWith('saved-closure')
  })

  it('skips the server and prevents another desktop recovery while the first is pending', async () => {
    const server = setup(true)
    server.globals.state.desktopClosureBootReady = true
    server.globals.state.pushedHumanAuth = null
    server.resume()
    expect(server.desktopClosureV2Host).not.toHaveBeenCalled()

    const f = setup()
    f.globals.state.desktopClosureBootReady = true
    f.globals.state.pushedHumanAuth = null
    const hold = Promise.withResolvers<{ phase: string; handle: string }>()
    f.discover.mockReturnValueOnce(hold.promise)
    f.resume()
    f.resume()
    expect(f.desktopClosureV2Host).toHaveBeenCalledOnce()
    hold.resolve({ phase: 'pending', handle: 'saved-closure' })
    await vi.waitFor(() => expect(f.recover).toHaveBeenCalledOnce())
    f.resume()
    expect(f.desktopClosureV2Host).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(f.recover).toHaveBeenCalledTimes(2))
  })
})
