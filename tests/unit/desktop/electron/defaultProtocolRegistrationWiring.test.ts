import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function register({ testMode = false, defaultApp = false, argv = ['/electron', './main.js'], platform = 'darwin', serverMode = false } = {}) {
  const app = { setAsDefaultProtocolClient: vi.fn(), getAppPath: vi.fn(() => '/actual/app') }
  const writeAppImageDesktopEntry = vi.fn()
  const process = { defaultApp, argv, execPath: '/electron', platform }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/desktop-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('if (!SERVER_MODE) registerDefaultDesktopProtocol(')
  const end = source.indexOf('  setupRendererCommandIpcHandlers()', start)
  if (start < 0 || end < 0) throw new Error('Missing default protocol registration')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/deep-link-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const registerDefaultDesktopProtocol = runInNewContext(`${outputText}\nexports.registerDefaultDesktopProtocol`, {
    exports: {}, require: () => ({ app, writeAppImageDesktopEntry }), process,
  })
  runInNewContext(source.slice(start, end), { registerDefaultDesktopProtocol, GUGU_LINK_SCHEME: 'client-scheme', IS_TEST_MODE: testMode, SERVER_MODE: serverMode })
  return { ...app, writeAppImageDesktopEntry, process }
}

describe('default desktop protocol registration', () => {
  it('registers only the selected scheme in a packaged app', () => {
    const app = register()
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith('client-scheme')
    expect(app.getAppPath).not.toHaveBeenCalled()
  })

  it('gives a packaged Linux app its desktop entry before asking the system to use it', () => {
    const linux = register({ platform: 'linux' })
    expect(linux.writeAppImageDesktopEntry).toHaveBeenCalledExactlyOnceWith(linux.process)
    expect(linux.writeAppImageDesktopEntry).toHaveBeenCalledBefore(linux.setAsDefaultProtocolClient)
    for (const other of [register(), register({ platform: 'win32' }), register({ platform: 'linux', defaultApp: true }), register({ platform: 'linux', testMode: true })]) {
      expect(other.writeAppImageDesktopEntry).not.toHaveBeenCalled()
    }
  })

  it('registers the dev executable with the app path and skips a launch without a script', () => {
    const app = register({ defaultApp: true })
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith('client-scheme', '/electron', ['/actual/app'])
    expect(register({ defaultApp: true, argv: ['/electron'] }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })

  it('leaves the registration to the window: a server, an account process included, registers nothing', () => {
    const server = register({ serverMode: true, platform: 'linux' })
    expect(server.setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(server.writeAppImageDesktopEntry).not.toHaveBeenCalled()
  })

  it('keeps the test profile from registering a system protocol', () => {
    expect(register({ testMode: true }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(register({ testMode: true, defaultApp: true }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })
})
