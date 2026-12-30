import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { formatBadgeCount, OVERLAY_BADGE_SIZE } from '../../../../apps/desktop/electron/tray-badge'

function loadTrayWiring(platform: NodeJS.Platform) {
  const app = { getAppPath: () => '/fixture/app', setBadgeCount: vi.fn(), focus: vi.fn(), quit: vi.fn() }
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
  const labels = { tooltip: 'App', show: 'Show', quit: 'Quit' }
  const globals = {
    app, focusMainWindow, mainWindow, nativeTheme, nativeImage, join, OVERLAY_BADGE_SIZE, formatBadgeCount,
    buildOverlayBadgeBitmap,
    process: { platform },
    paintBadgeOnBitmap: vi.fn(),
    hostCopy: () => ({ tray: labels }),
    Menu: { buildFromTemplate: (template: unknown) => template },
    Tray: vi.fn(function () { return tray }),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/desktop-tray-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const host = runInNewContext(`${outputText}\n({ ...exports.createDesktopTrayHost(options), setWindowsTrayIcon: exports.setWindowsTrayIcon })`, {
    require: () => globals,
    process: globals.process,
    exports: {},
    options: {
      state: { mainWindow },
      focusMainWindow,
      setDockBadge: app.setBadgeCount,
      setTaskbarBadge: (_window: typeof mainWindow, icon: unknown, label: string) => mainWindow.setOverlayIcon(icon, label),
    },
  }) as {
    setWindowsTrayIcon: (icon: { resize: (size: { width: number; height: number }) => unknown } | null) => void
    startTray: () => void
    refreshTrayChrome: () => void
    applyUnreadBadge: () => void
    setUnreadChatMessages: (count: number) => void
    setTrayBadgeEnabled: (enabled: boolean) => void
  }
  return { host, app, labels, focusMainWindow, mainWindow, nativeTheme, tray, nativeImage, buildOverlayBadgeBitmap, overlay }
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

  it('uses the Windows icon before tray startup and redraws the existing badge on switch and restore', () => {
    const f = loadTrayWiring('win32')
    const icon = { resize: vi.fn(() => f.nativeImage.createFromPath('channel.ico')) }
    f.host.setWindowsTrayIcon(icon)
    f.host.startTray()
    expect(icon.resize).toHaveBeenCalledWith({ width: 16, height: 16 })
    expect(f.tray.setImage).toHaveBeenLastCalledWith(expect.objectContaining({ path: 'channel.ico' }))
    f.host.setUnreadChatMessages(7)
    f.nativeTheme.shouldUseDarkColors = true
    f.nativeTheme.on.mock.calls[0]![1]()
    expect(f.nativeImage.createFromPath).toHaveBeenCalledOnce()
    expect(f.mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(expect.anything(), '7')
    f.host.setWindowsTrayIcon(null)
    expect(f.nativeImage.createFromPath).toHaveBeenLastCalledWith('/fixture/app/build-resources/tray-icon-dark.ico')
    expect(f.mainWindow.setOverlayIcon).toHaveBeenLastCalledWith(expect.anything(), '7')
  })

  it('opens the window from either button on macOS, with no menu', () => {
    const f = loadTrayWiring('darwin')
    f.host.startTray()
    f.labels.tooltip = '咕咕'
    f.host.refreshTrayChrome()
    expect(f.tray.setContextMenu).not.toHaveBeenCalled()
    expect(f.tray.setToolTip).toHaveBeenLastCalledWith('咕咕')
    expect(f.tray.on.mock.calls.map(([event]) => event)).toEqual(['click', 'right-click'])
    for (const [i, [, open]] of f.tray.on.mock.calls.entries()) {
      open()
      expect(f.app.focus).toHaveBeenNthCalledWith(i + 1, { steal: true })
      expect(f.focusMainWindow).toHaveBeenCalledTimes(i + 1)
    }
    expect(f.app.quit).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux'] as const)('keeps the native menu and click action on %s', platform => {
    const f = loadTrayWiring(platform)
    f.host.startTray()
    expect(f.tray.setToolTip).toHaveBeenCalledExactlyOnceWith('App')
    const menu = f.tray.setContextMenu.mock.calls[0]![0] as { label?: string; type?: string; click?: () => void }[]
    expect(menu.map(item => item.label ?? item.type)).toEqual(['Show', 'separator', 'Quit'])
    menu[0]!.click!()
    expect(f.tray.on.mock.calls.map(([event]) => event)).toEqual(['click'])
    f.tray.on.mock.calls[0]![1]()
    menu[2]!.click!()
    expect(f.focusMainWindow).toHaveBeenCalledTimes(2)
    expect(f.app.focus).not.toHaveBeenCalled()
    expect(f.app.quit).toHaveBeenCalledOnce()
  })

  it('fails loudly on a missing icon', () => {
    const f = loadTrayWiring('linux')
    f.nativeImage.createFromPath.mockImplementationOnce(path => ({
      path, isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0),
    }))
    expect(f.host.startTray).toThrow('TRAY_ICON_MISSING: /fixture/app/build-resources/tray-icon-light.png')
  })
})
