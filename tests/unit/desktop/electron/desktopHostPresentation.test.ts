import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const apply = vi.fn(() => true)
  const current = vi.fn(() => 'en-US')
  const emdashBridge = { setSessionHostCopy: vi.fn(), setSessionHostLocale: vi.fn() }
  const refreshTrayChrome = vi.fn()
  const setTrayBadgeEnabled = vi.fn()
  const send = vi.fn()
  let windowTold = () => {}
  const globals = {
    hostLocaleInstalled: () => true,
    onWindowAppearance: (listener: () => void) => { windowTold = listener },
    hostLocaleStore: () => ({ apply, current }),
    state: { emdashBridge, mainWindow: { webContents: { send } } },
    hostCopy: () => ({ sessionHost: 'session-copy', windowChrome: 'chrome-copy' }),
    trayHost: { refreshTrayChrome, setTrayBadgeEnabled },
    refreshApplicationMenu: vi.fn(),
    applyNativeThemePreference: vi.fn(),
    nativeTheme: { type: 'native-theme' },
    process: { platform: 'darwin' },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const {\n  publishSessionHostLocale, applyHostLocale')
  const end = source.indexOf('\n})', start) + '\n})'.length
  if (start < 0 || end < start) throw new Error('Missing desktop presentation wiring')
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-host-presentation.ts', import.meta.url), 'utf8')
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  const { outputText: helperJs } = ts.transpileModule(helper, { compilerOptions })
  const createDesktopHostPresentation = runInNewContext(`${helperJs}\nexports.createDesktopHostPresentation`, {
    process: globals.process, exports: {}, require: () => globals,
  })
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({
    applyHostLocale, applyDevicePreferences, currentHostLocale,
    follow: (listener: () => void) => { hostPresentationListeners.add(listener); return () => hostPresentationListeners.delete(listener) },
  })`, { compilerOptions })
  const presentation = runInNewContext(outputText, { ...globals, createDesktopHostPresentation }) as {
    applyHostLocale: (locale: string) => void
    applyDevicePreferences: (preferences: object) => void
    currentHostLocale: () => string
    follow: (listener: () => void) => () => void
  }
  return { ...globals, windowTold: () => windowTold(), emdashBridge, presentation, apply, current, refreshTrayChrome, setTrayBadgeEnabled, send }
}

describe('desktop host presentation', () => {
  it('updates the tray, menu, session host and window in order on a real locale change', () => {
    const f = setup()
    const listener = vi.fn()
    const stop = f.presentation.follow(listener)
    f.apply.mockReturnValueOnce(false)
    f.presentation.applyHostLocale('en-US')
    expect(listener).not.toHaveBeenCalled()
    expect(f.refreshTrayChrome).not.toHaveBeenCalled()
    f.current.mockReturnValue('zh-CN')
    f.presentation.applyHostLocale('zh-CN')
    expect(f.presentation.currentHostLocale()).toBe('zh-CN')
    expect(f.emdashBridge.setSessionHostCopy).toHaveBeenCalledExactlyOnceWith('session-copy')
    expect(f.emdashBridge.setSessionHostLocale).toHaveBeenCalledExactlyOnceWith('zh-CN')
    expect(f.send).toHaveBeenCalledExactlyOnceWith('window-chrome:labels-changed', 'chrome-copy')
    expect(f.refreshTrayChrome.mock.invocationCallOrder[0]).toBeLessThan(f.refreshApplicationMenu.mock.invocationCallOrder[0])
    expect(f.send.mock.invocationCallOrder[0]).toBeLessThan(listener.mock.invocationCallOrder[0])
    stop()
    f.presentation.applyHostLocale('en-US')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  // An account's process of the desktop: the window said it is drawn differently.
  it('follows the window: a language change once for all who follow it, a tone change alone too', () => {
    const f = setup()
    const listener = vi.fn()
    f.presentation.follow(listener)
    f.windowTold()
    expect(f.apply).toHaveBeenLastCalledWith(undefined)
    expect(f.emdashBridge.setSessionHostLocale).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledTimes(1)
    f.apply.mockReturnValue(false)
    f.windowTold()
    expect(f.emdashBridge.setSessionHostLocale).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('sets theme first and tray badge preference last even if locale is unchanged', () => {
    const f = setup()
    f.apply.mockReturnValue(false)
    f.presentation.applyDevicePreferences({ theme: 'dark', locale: 'en-US', trayBadge: true })
    expect(f.applyNativeThemePreference).toHaveBeenCalledExactlyOnceWith('darwin', f.nativeTheme, 'dark')
    expect(f.apply).toHaveBeenCalledExactlyOnceWith('en-US')
    expect(f.setTrayBadgeEnabled).toHaveBeenCalledExactlyOnceWith(true)
    expect(f.applyNativeThemePreference.mock.invocationCallOrder[0]).toBeLessThan(f.apply.mock.invocationCallOrder[0])
    expect(f.apply.mock.invocationCallOrder[0]).toBeLessThan(f.setTrayBadgeEnabled.mock.invocationCallOrder[0])
    expect(f.emdashBridge.setSessionHostLocale).not.toHaveBeenCalled()
  })
})
