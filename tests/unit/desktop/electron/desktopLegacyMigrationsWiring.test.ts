import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type MigrationLog = { info: (message: string, fields?: object) => void; warn: (message: string, fields?: object) => void }

function start(ownsLock: boolean, SERVER_MODE = false) {
  const removeLegacyBrowserLogins = vi.fn((_dir: string, _log: MigrationLog) => {})
  const removeLegacyAssistantPanelState = vi.fn((_dir: string, _log: MigrationLog) => {})
  const app = { getPath: vi.fn(() => '/user/data'), requestSingleInstanceLock: vi.fn(() => ownsLock), quit: vi.fn() }
  const resolveGuguHome = vi.fn(() => '/gugu/home')
  const process = { env: { GUGU_HOME: '/gugu/home' }, stderr: { write: vi.fn() } }
  const browserLog = { info: vi.fn(), warn: vi.fn() }
  const panelLog = { info: vi.fn(), warn: vi.fn() }
  const createLogger = vi.fn((scope: string) => scope === 'browser/saved-login-migration' ? browserLog : panelLog)
  // Claude never ran here: no account to keep for it (claudeLastAccount.test.ts).
  const claude = { existsSync: () => false, join: posix.join, homePath: posix.join, agentHomesHome: () => '/gugu/home', AGENT_HOMES_DIRNAME: 'agent-homes', humanAuthSessionFile: () => '/gugu/home/auth.json', accountProcessModeOn: () => false }
  const globals = { ...claude, app, createLogger, removeLegacyBrowserLogins, removeLegacyAssistantPanelState, resolveGuguHome, process, SERVER_MODE }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const from = source.indexOf('const hasSingleInstanceLock =')
  const to = source.indexOf('let startSessionpageAgentRehydration!', from)
  if (from < 0 || to < 0) throw new Error('Missing startup migration wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-startup-maintenance.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const acquireDesktopInstance: typeof import('../../../../apps/desktop/electron/desktop-startup-maintenance').acquireDesktopInstance = runInNewContext(`${outputText}\nexports.acquireDesktopInstance`, {
    exports: {}, require: () => globals, process,
  })
  const hasSingleInstanceLock: boolean = runInNewContext(`${source.slice(from, to)}\nhasSingleInstanceLock`, { ...globals, acquireDesktopInstance })
  return { ...globals, browserLog, panelLog, hasSingleInstanceLock }
}

describe('legacy desktop startup migrations', () => {
  it('does not read or migrate either directory without the instance lock', () => {
    const f = start(false)
    expect(f.hasSingleInstanceLock).toBe(false)
    expect(f.app.requestSingleInstanceLock).toHaveBeenCalledTimes(1)
    expect(f.app.quit).toHaveBeenCalledTimes(1)
    expect(f.process.stderr.write).not.toHaveBeenCalled()
    expect(f.app.getPath).not.toHaveBeenCalled()
    expect(f.resolveGuguHome).not.toHaveBeenCalled()
    expect(f.removeLegacyBrowserLogins).not.toHaveBeenCalled()
    expect(f.removeLegacyAssistantPanelState).not.toHaveBeenCalled()
  })

  it('reports a duplicate server data directory before quitting', () => {
    const f = start(false, true)
    expect(f.hasSingleInstanceLock).toBe(false)
    expect(f.app.getPath).toHaveBeenCalledExactlyOnceWith('userData')
    expect(f.process.stderr.write).toHaveBeenCalledExactlyOnceWith('[server] 这个数据目录上已经有一个咕咕 server 在跑(/user/data)\n')
    expect(f.process.stderr.write.mock.invocationCallOrder[0]).toBeLessThan(f.app.quit.mock.invocationCallOrder[0])
    expect(f.removeLegacyBrowserLogins).not.toHaveBeenCalled()
    expect(f.removeLegacyAssistantPanelState).not.toHaveBeenCalled()
  })

  it('migrates browser state before assistant state and keeps their log scopes separate', () => {
    const f = start(true)
    expect(f.hasSingleInstanceLock).toBe(true)
    expect(f.app.quit).not.toHaveBeenCalled()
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
