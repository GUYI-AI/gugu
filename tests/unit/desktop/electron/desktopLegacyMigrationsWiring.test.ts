import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type MigrationLog = { info: (message: string, fields?: object) => void; warn: (message: string, fields?: object) => void }

function start(hasSingleInstanceLock: boolean) {
  const removeLegacyBrowserLogins = vi.fn((_dir: string, _log: MigrationLog) => {})
  const removeLegacyAssistantPanelState = vi.fn((_dir: string, _log: MigrationLog) => {})
  const app = { getPath: vi.fn(() => '/user/data'), requestSingleInstanceLock: () => hasSingleInstanceLock, quit: vi.fn() }
  const resolveGuguHome = vi.fn(() => '/gugu/home')
  const process = { env: { GUGU_HOME: '/gugu/home' } }
  const browserLog = { info: vi.fn(), warn: vi.fn() }
  const panelLog = { info: vi.fn(), warn: vi.fn() }
  const createLogger = vi.fn((scope: string) => scope === 'browser/saved-login-migration' ? browserLog : panelLog)
  const globals = { app, createLogger, removeLegacyBrowserLogins, removeLegacyAssistantPanelState, resolveGuguHome, process, hasSingleInstanceLock }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-startup-maintenance.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const runLegacyDesktopMigrations = runInNewContext(`${outputText}\nexports.runLegacyDesktopMigrations`, {
    exports: {}, require: () => globals, process,
  })
  const stage = readFileSync(new URL('../../../../apps/desktop/electron/desktop-early-startup.ts', import.meta.url), 'utf8')
  const startup = ts.transpileModule(stage, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  runInNewContext(`${startup.outputText}\nexports.requestDesktopStartupLock(false)`, {
    exports: {},
    require: (id: string) => id === './desktop-startup-maintenance' ? { runLegacyDesktopMigrations } : globals,
  })
  return { ...globals, browserLog, panelLog }
}

describe('legacy desktop startup migrations', () => {
  it('does not read or migrate either directory without the instance lock', () => {
    const f = start(false)
    expect(f.app.getPath).not.toHaveBeenCalled()
    expect(f.resolveGuguHome).not.toHaveBeenCalled()
    expect(f.removeLegacyBrowserLogins).not.toHaveBeenCalled()
    expect(f.removeLegacyAssistantPanelState).not.toHaveBeenCalled()
  })

  it('migrates browser state before assistant state and keeps their log scopes separate', () => {
    const f = start(true)
    expect(f.app.getPath).toHaveBeenCalledExactlyOnceWith('userData')
    expect(f.resolveGuguHome).toHaveBeenCalledExactlyOnceWith(f.process.env)
    expect(f.removeLegacyBrowserLogins).toHaveBeenCalledExactlyOnceWith('/user/data', expect.any(Object))
    expect(f.removeLegacyAssistantPanelState).toHaveBeenCalledExactlyOnceWith('/gugu/home', expect.any(Object))
    expect(f.removeLegacyBrowserLogins.mock.invocationCallOrder[0]).toBeLessThan(f.removeLegacyAssistantPanelState.mock.invocationCallOrder[0])
    const browser = f.removeLegacyBrowserLogins.mock.calls[0][1]
    const panel = f.removeLegacyAssistantPanelState.mock.calls[0][1]
    browser.info('browser updated')
    panel.warn('panel deferred', { count: 2 })
    expect(f.browserLog.info).toHaveBeenCalledExactlyOnceWith({}, 'browser updated')
    expect(f.panelLog.warn).toHaveBeenCalledExactlyOnceWith({ count: 2 }, 'panel deferred')
  })
})
