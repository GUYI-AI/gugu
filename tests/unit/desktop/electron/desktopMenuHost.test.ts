import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const win = { isDestroyed: vi.fn(() => false), webContents: { send: vi.fn() }, close: vi.fn() }
  const ipcMain = { on: vi.fn() }
  const route = vi.fn((_target: unknown, _main: unknown, _toRenderer: () => void, _closeWindow: () => void) => {})
  const menuCloseRouting = { route, claim: vi.fn() }
  const applyApplicationMenu = vi.fn((_input: {
    locked: boolean; settingsLabel: string; keyboard: object | undefined
    closeFromMenu: (window: typeof win | null, tabFirst: boolean) => void
    openSettings: () => void
  }) => {})
  const live = { locked: false, settings: 'Settings' }
  const globals = {
    process: { platform: 'linux' },
    childFrameName: vi.fn(() => 'pop'), ipcMain, applyApplicationMenu, state: { mainWindow: win },
    focusMainWindow: vi.fn(), createMenuCloseRouting: () => menuCloseRouting,
    menuCloseChannel: { name: 'close' }, menuCloseHandlerChannel: { name: 'claim' }, menuOpenSettingsChannel: { name: 'settings' },
    isDevtoolsLocked: () => live.locked,
    hostCopy: () => ({ appMenu: { settings: live.settings } }),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const menuCloseRouting = createMenuCloseRouting()')
  const end = source.indexOf('const {\n  publishSessionHostLocale,', start)
  if (start < 0 || end < 0) throw new Error('Missing application menu wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({
    refresh: refreshApplicationMenu,
    keyboardChanged,
  })`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/desktop-menu-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopMenuHost = runInNewContext(`${helperJs}\nexports.createDesktopMenuHost`, {
    exports: {}, require: () => globals,
  })
  const menu = runInNewContext(outputText, { ...globals, createDesktopMenuHost }) as { refresh: () => void; keyboardChanged: (value: object) => void }
  return { ...globals, win, menuCloseRouting, menu, live }
}

describe('desktop application menu host', () => {
  it('refreshes keyboard, language and DevTools policy and accepts an exact renderer claim', () => {
    const f = setup()
    f.menu.refresh()
    expect(f.applyApplicationMenu).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      settingsLabel: 'Settings', locked: false, keyboard: undefined,
    }))
    const [channel, claim] = f.ipcMain.on.mock.calls[0]
    expect(channel).toBe('claim')
    claim({ sender: { id: 9 } }, 'true')
    claim({ sender: { id: 9 } }, true)
    expect(f.menuCloseRouting.claim.mock.calls).toEqual([[9, false], [9, true]])
    f.live.settings = '设置'
    f.live.locked = true
    f.menu.keyboardChanged({ close: 'Super+W' })
    expect(f.applyApplicationMenu).toHaveBeenLastCalledWith(expect.objectContaining({
      settingsLabel: '设置', locked: true, keyboard: { close: 'Super+W' },
    }))
  })

  it('opens settings in the live main window and delegates close handling to the router', () => {
    const f = setup()
    f.menu.refresh()
    const [menu] = f.applyApplicationMenu.mock.calls[0]
    menu.openSettings()
    expect(f.focusMainWindow).toHaveBeenCalledTimes(1)
    expect(f.win.webContents.send).toHaveBeenCalledExactlyOnceWith('settings')
    menu.closeFromMenu(f.win, true)
    const [window, main, rendererClose, nativeClose] = f.menuCloseRouting.route.mock.calls[0]
    expect(window).toBe(f.win)
    expect(main).toBe(f.win)
    rendererClose()
    nativeClose()
    expect(f.win.webContents.send).toHaveBeenLastCalledWith('close', { tabFirst: true, frameName: undefined })
    expect(f.win.close).toHaveBeenCalledTimes(1)
    const child = { ...f.win, close: vi.fn() }
    menu.closeFromMenu(child, false)
    const [, , send] = f.menuCloseRouting.route.mock.calls[1]
    send()
    expect(f.win.webContents.send).toHaveBeenLastCalledWith('close', { tabFirst: false, frameName: 'pop' })
    f.win.isDestroyed.mockReturnValue(true)
    menu.openSettings()
    expect(f.focusMainWindow).toHaveBeenCalledTimes(1)
  })
})
