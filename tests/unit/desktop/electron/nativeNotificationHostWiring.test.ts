import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(testMode = false, platform: NodeJS.Platform = 'win32') {
  const notifications: Notice[] = []
  class Notice {
    readonly show = vi.fn()
    readonly on = vi.fn()
    readonly once = vi.fn()
    constructor(readonly content: { title: string; body: string }) { notifications.push(this) }
  }
  let state: Record<string, unknown> = { existing: 'kept' }
  const mainWindow = { isFocused: vi.fn(() => false), isDestroyed: vi.fn(() => false), show: vi.fn(), focus: vi.fn() }
  const globals = {
    IS_TEST_MODE: testMode, mainWindow, state: { mainWindow }, Notification: Notice,
    notificationGate: { usable: vi.fn(async () => true) },
    readAppState: () => state,
    writeAppState: vi.fn((value: Record<string, unknown>) => { state = value }),
    hostCopy: () => ({
      notifications: { closeToTray: { title: 'Tray', body: 'Hidden', macBody: 'Hidden on a Mac' }, authExpired: { title: 'Sign in', body: 'Expired' } },
    }),
    notificationLogger: { warn: vi.fn() },
    console: { warn: vi.fn() },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const { maybeShowCloseToTrayHint,')
  const end = source.indexOf('// 主窗口渲染进程没了', start)
  if (start < 0 || end < 0) throw new Error('Missing native notification wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/app-notification-host.ts', import.meta.url), 'utf8')
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  const { outputText: helperJs } = ts.transpileModule(helper, { compilerOptions })
  const createNativeAppNotifications = runInNewContext(`${helperJs}\nexports.createNativeAppNotifications`, {
    exports: {}, require: () => globals, process: { platform },
  })
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({
    maybeShowCloseToTrayHint, showAuthExpiredNotification, notify: notifyPasswordVault,
  })`, { compilerOptions })
  const notices = runInNewContext(outputText, { ...globals, createNativeAppNotifications }) as {
    maybeShowCloseToTrayHint: () => Promise<void>
    showAuthExpiredNotification: (message: string) => Promise<void>
    notify: (title: string, body: string) => void
  }
  return { ...globals, notifications, notices }
}

describe('native notification host wiring', () => {
  it('shows the tray hint once and preserves the rest of the app state', async () => {
    const f = setup()
    await f.notices.maybeShowCloseToTrayHint()
    await f.notices.maybeShowCloseToTrayHint()
    expect(f.notifications.map(item => item.content)).toEqual([{ title: 'Tray', body: 'Hidden' }])
    expect(f.notifications[0].show).toHaveBeenCalledExactlyOnceWith()
    expect(f.writeAppState).toHaveBeenCalledExactlyOnceWith({ existing: 'kept', closeToTrayHintShown: true })
  })

  it('says how to quit on macOS, where the menu bar icon has no menu', async () => {
    const f = setup(false, 'darwin')
    await f.notices.maybeShowCloseToTrayHint()
    expect(f.notifications.map(item => item.content)).toEqual([{ title: 'Tray', body: 'Hidden on a Mac' }])
  })

  it('keeps the expired-auth report when test mode or the system suppresses a banner', async () => {
    const testMode = setup(true)
    await testMode.notices.showAuthExpiredNotification('auth expired')
    expect(testMode.console.warn).toHaveBeenCalledExactlyOnceWith('auth expired')
    expect(testMode.notificationGate.usable).not.toHaveBeenCalled()
    expect(testMode.notifications).toEqual([])
    const unsupported = setup()
    unsupported.notificationGate.usable.mockResolvedValue(false)
    await unsupported.notices.showAuthExpiredNotification('auth expired')
    expect(unsupported.console.warn).toHaveBeenCalledExactlyOnceWith('auth expired')
    expect(unsupported.notifications).toEqual([])
  })

  it('shows a password banner only outside a focused window and focuses it on click', async () => {
    const f = setup()
    f.mainWindow.isFocused.mockReturnValueOnce(true)
    f.notices.notify('Password', 'First')
    expect(f.notificationGate.usable).not.toHaveBeenCalled()
    f.notices.notify('Password', 'Second')
    await Promise.resolve()
    expect(f.notifications.map(item => item.content)).toEqual([{ title: 'Password', body: 'Second' }])
    const [event, click] = f.notifications[0].on.mock.calls[0]
    expect(event).toBe('click')
    click()
    expect(f.mainWindow.show).toHaveBeenCalledExactlyOnceWith()
    expect(f.mainWindow.focus).toHaveBeenCalledExactlyOnceWith()
  })
})
