import { app, Menu, nativeImage, nativeTheme, Tray, type BrowserWindow, type NativeImage } from 'electron'
import { join } from 'path'
import type { InstalledAppearance } from './installed-appearance'
import { hostCopy } from './host-locale-store'
import { OVERLAY_BADGE_SIZE, buildOverlayBadgeBitmap, formatBadgeCount, paintBadgeOnBitmap } from './tray-badge'

export function createDesktopTrayHost({ state, appearance, focusMainWindow, setDockBadge, setTaskbarBadge }: {
  state: Readonly<{ mainWindow: BrowserWindow | null }>
  appearance?: () => InstalledAppearance | null
  focusMainWindow: () => void
  setDockBadge: (count: number) => void
  setTaskbarBadge: (window: BrowserWindow, icon: NativeImage | null, label: string) => void
}) {
  let tray: Tray | null = null
  let installed: InstalledAppearance | null = null

  function loadTrayIcon(): NativeImage {
    if (installed) return installed.icon.resize({ width: 16, height: 16 })
    let asset = 'tray-iconTemplate.png'
    if (process.platform !== 'darwin') {
      const tone = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
      const extension = process.platform === 'win32' ? 'ico' : 'png'
      asset = `tray-icon-${tone}.${extension}`
    }
    // @@@tray-icon-blank Resolve against the application root. The path relative to dist-electron used to
    // miss build-resources and silently leave an empty macOS menu item. See gen-tray-icons.py for 16/32 px templates.
    const iconPath = join(app.getAppPath(), 'build-resources', asset)
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error(`TRAY_ICON_MISSING: ${iconPath}`)
    return icon
  }

  function refreshTrayChrome(): void {
    if (!tray) return
    const labels = hostCopy().tray
    const name = installed?.name ?? labels.tooltip
    tray.setToolTip(name)
    // On macOS a context menu consumes the click, including after a locale change.
    if (process.platform === 'darwin') return
    const named = (label: string) => label.replace(labels.tooltip, () => name)
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: named(labels.show), click: () => focusMainWindow() },
      { type: 'separator' },
      { label: named(labels.quit), click: () => app.quit() },
    ]))
  }

  // The badge counts unread chat messages after muting rules.
  // @@@5295 #6433 Owner 2026-09-24:「我们只算消息聊天未读消息吧」. Including completed agent tasks double-counted replies and produced a badge users could not reconcile or clear.
  let unreadChatMessages = 0
  let trayBadgeEnabled = true

  function applyUnreadBadge(): void {
    const total = trayBadgeEnabled ? unreadChatMessages : 0
    const label = formatBadgeCount(total)

    if (process.platform === 'darwin') {
      // Keep the macOS template image monochrome and show the count beside it.
      setDockBadge(total)
      tray?.setTitle(label)
      return
    }
    tray?.setImage(badgedTrayIcon(label))
    if (process.platform !== 'win32') return
    const window = state.mainWindow
    if (window && !window.isDestroyed()) {
      // ⚠️ #5929 Windows adds the overlay to the existing taskbar icon. Pass the badge alone to avoid two birds.
      setTaskbarBadge(window, label ? overlayBadgeIcon(label) : null, label)
    }
  }

  /** Windows overlays the badge on its existing app icon. */
  function overlayBadgeIcon(label: string): NativeImage {
    const size = OVERLAY_BADGE_SIZE
    return nativeImage.createFromBitmap(buildOverlayBadgeBitmap(label, size), { width: size, height: size })
  }

  function badgedTrayIcon(label: string): NativeImage {
    const base = loadTrayIcon()
    if (!label) return base
    const { width, height } = base.getSize()
    if (width === 0 || height === 0) return base
    const bitmap = base.toBitmap()
    paintBadgeOnBitmap(bitmap, width, height, label)
    return nativeImage.createFromBitmap(bitmap, { width, height })
  }

  function openFromTray(): void {
    // Focusing a covered window alone leaves the other app active on macOS.
    if (process.platform === 'darwin') app.focus({ steal: true })
    focusMainWindow()
  }

  function startTray(): void {
    installed = process.platform === 'win32' ? appearance?.() ?? null : null
    if (installed) state.mainWindow?.setIcon(installed.icon)
    tray = new Tray(loadTrayIcon())
    refreshTrayChrome()
    applyUnreadBadge()
    // 2026-12-26: either button opens the window on macOS. Other platforms keep the right-click menu.
    tray.on('click', openFromTray)
    if (process.platform === 'darwin') tray.on('right-click', openFromTray)
    // @@@5295 Redraw the badge with the new icon color. Loading only the base image would erase the count.
    nativeTheme.on('updated', () => {
      if (process.platform !== 'darwin') applyUnreadBadge()
    })
  }

  function setTrayBadgeEnabled(enabled: boolean): void {
    if (trayBadgeEnabled === enabled) return
    trayBadgeEnabled = enabled
    applyUnreadBadge()
  }

  return {
    startTray, refreshTrayChrome, applyUnreadBadge, setTrayBadgeEnabled,
    currentTray: () => tray,
    setUnreadChatMessages: (count: number) => { unreadChatMessages = count },
  }
}
