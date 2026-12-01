import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { formatBadgeCount, OVERLAY_BADGE_SIZE } from '../../../../apps/desktop/electron/tray-badge'

function loadTrayWiring(platform: NodeJS.Platform) {
  const app = { getAppPath: () => '/fixture/app', setBadgeCount: vi.fn(), quit: vi.fn() }
  const focusMainWindow = vi.fn()
  const mainWindow = { isDestroyed: () => false, setOverlayIcon: vi.fn() }
  const nativeTheme = { shouldUseDarkColors: false, on: vi.fn<(_event: string, _cb: () => void) => void>() }
  const tray = {
    setToolTip: vi.fn(), setContextMenu: vi.fn(), setTitle: vi.fn(), setImage: vi.fn(),
    on: vi.fn<(_event: string, _cb: () => void) => void>(),
  }
  const nativeImage = {
    createFromPath: vi.fn((path: string) => ({
      path, isEmpty: (): boolean => false, getSize: () => ({ width: 16, height: 16 }), toBitmap: () => Buffer.alloc(16 * 16 * 4),
    })),
    createFromBitmap: vi.fn((_bytes: Buffer, size: { width: number; height: number }) => ({ ...size })),
  }
  const overlay = Buffer.alloc(OVERLAY_BADGE_SIZE * OVERLAY_BADGE_SIZE * 4)
  const buildOverlayBadgeBitmap = vi.fn(() => overlay)
  const globals = {
    app, focusMainWindow, mainWindow, nativeTheme, nativeImage, join, OVERLAY_BADGE_SIZE, formatBadgeCount,
    buildOverlayBadgeBitmap,
    process: { platform },
    paintBadgeOnBitmap: vi.fn(),
    applyNativeThemePreference: vi.fn(),
    applyHostLocale: vi.fn(),
    hostCopy: () => ({ tray: { tooltip: 'App', show: 'Show', quit: 'Quit' } }),
    Menu: { buildFromTemplate: (template: unknown) => template },
    Tray: vi.fn(function () { return tray }),
  }
  const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const chrome = main.indexOf('function trayIconPath(')
  const chromeEnd = main.indexOf('/**\n * @@@5301', chrome)
  const prefs = main.indexOf('function applyDevicePreferences(')
  const prefsEnd = main.indexOf('function currentHostLocale(', prefs)
  const start = main.indexOf('tray = new Tray(loadTrayIcon())')
  const end = main.indexOf("app.on('activate'", start)
  expect(chrome).toBeGreaterThanOrEqual(0)
  expect(chromeEnd).toBeGreaterThan(chrome)
  expect(prefsEnd).toBeGreaterThan(prefs)
  expect(end).toBeGreaterThan(start)
  const { outputText } = ts.transpileModule(
    `let tray = null;\n${main.slice(chrome, chromeEnd)}\n${main.slice(prefs, prefsEnd)}
      function startTray() { ${main.slice(start, end)} }
      const setUnreadChatMessages = (count: number) => { unreadChatMessages = count }
      const setTrayBadgeEnabled = (enabled: boolean) => applyDevicePreferences({ trayBadge: enabled })
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  )
  const host = runInNewContext(
    `${outputText}\n({ startTray, refreshTrayChrome, applyUnreadBadge, setUnreadChatMessages, setTrayBadgeEnabled })`, globals,
  ) as {
    startTray: () => void
    refreshTrayChrome: () => void
    applyUnreadBadge: () => void
    setUnreadChatMessages: (count: number) => void
    setTrayBadgeEnabled: (enabled: boolean) => void
  }
  return { host, app, focusMainWindow, mainWindow, nativeTheme, tray, nativeImage, buildOverlayBadgeBitmap, overlay }
}

describe('desktop tray wiring', () => {
  it('uses the macOS template icon and keeps Dock count and status-bar text in sync', () => {
    const f = loadTrayWiring('darwin')
    f.host.setUnreadChatMessages(128)
    f.host.startTray()
    expect(f.nativeImage.createFromPath).toHaveBeenCalledExactlyOnceWith('/fixture/app/build-resources/tray-iconTemplate.png')
    expect(f.app.setBadgeCount).toHaveBeenCalledExactlyOnceWith(128)
    expect(f.tray.setTitle).toHaveBeenCalledExactlyOnceWith('99+')
    expect(f.tray.setImage).not.toHaveBeenCalled()
    f.nativeTheme.on.mock.calls[0]![1]()
    expect(f.tray.setTitle).toHaveBeenCalledOnce()
    f.host.setTrayBadgeEnabled(false)
    expect(f.app.setBadgeCount).toHaveBeenLastCalledWith(0)
    expect(f.tray.setTitle).toHaveBeenLastCalledWith('')
  })

  it('redraws the Windows badge on theme changes and clears the separate taskbar overlay', () => {
    const f = loadTrayWiring('win32')
    f.host.setUnreadChatMessages(3)
    f.host.startTray()
    expect(f.nativeImage.createFromPath).toHaveBeenCalledWith('/fixture/app/build-resources/tray-icon-light.ico')
    expect(f.buildOverlayBadgeBitmap).toHaveBeenCalledExactlyOnceWith('3', OVERLAY_BADGE_SIZE)
    expect(f.nativeImage.createFromBitmap).toHaveBeenLastCalledWith(f.overlay, { width: OVERLAY_BADGE_SIZE, height: OVERLAY_BADGE_SIZE })
    f.nativeTheme.shouldUseDarkColors = true
    f.nativeTheme.on.mock.calls[0]![1]()
    expect(f.nativeImage.createFromPath).toHaveBeenLastCalledWith('/fixture/app/build-resources/tray-icon-dark.ico')
    expect(f.buildOverlayBadgeBitmap).toHaveBeenCalledTimes(2)
    f.host.setTrayBadgeEnabled(false)
    expect(f.mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
    expect(f.app.setBadgeCount).not.toHaveBeenCalled()
  })

  it('keeps the native menu, focus action and fail-loud missing icon', () => {
    const f = loadTrayWiring('linux')
    f.host.startTray()
    expect(f.tray.setToolTip).toHaveBeenCalledExactlyOnceWith('App')
    const menu = f.tray.setContextMenu.mock.calls[0]![0] as { label?: string; type?: string; click?: () => void }[]
    expect(menu.map(item => item.label ?? item.type)).toEqual(['Show', 'separator', 'Quit'])
    menu[0]!.click!()
    f.tray.on.mock.calls[0]![1]()
    menu[2]!.click!()
    expect(f.focusMainWindow).toHaveBeenCalledTimes(2)
    expect(f.app.quit).toHaveBeenCalledOnce()
    f.nativeImage.createFromPath.mockImplementationOnce(path => ({
      path, isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0),
    }))
    expect(f.host.startTray).toThrow('TRAY_ICON_MISSING: /fixture/app/build-resources/tray-icon-light.png')
  })
})
