import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

function register({ testMode = false, defaultApp = false, argv = ['/electron', './main.js'] } = {}) {
  const app = { setAsDefaultProtocolClient: vi.fn(), getAppPath: vi.fn(() => '/actual/app') }
  const process = { defaultApp, argv, execPath: '/electron' }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  // @@@deeplink-register')
  const end = source.indexOf('  setupRendererCommandIpcHandlers()', start)
  if (start < 0 || end < 0) throw new Error('Missing default protocol registration')
  runInNewContext(source.slice(start, end), { app, process, GUGU_LINK_SCHEME: 'client-scheme', IS_TEST_MODE: testMode })
  return app
}

describe('default desktop protocol registration', () => {
  it('registers only the selected scheme in a packaged app', () => {
    const app = register()
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith('client-scheme')
    expect(app.getAppPath).not.toHaveBeenCalled()
  })

  it('registers the dev executable with the app path and skips a launch without a script', () => {
    const app = register({ defaultApp: true })
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledExactlyOnceWith('client-scheme', '/electron', ['/actual/app'])
    expect(register({ defaultApp: true, argv: ['/electron'] }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })

  it('keeps the test profile from registering a system protocol', () => {
    expect(register({ testMode: true }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(register({ testMode: true, defaultApp: true }).setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })
})
