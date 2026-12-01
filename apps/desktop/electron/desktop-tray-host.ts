import { app, Menu, nativeImage, nativeTheme, Tray, type BrowserWindow, type NativeImage } from 'electron'
import { join } from 'path'
import { hostCopy } from './host-locale-store'
import { OVERLAY_BADGE_SIZE, buildOverlayBadgeBitmap, formatBadgeCount, paintBadgeOnBitmap } from './tray-badge'

export function createDesktopTrayHost({ mainWindow, focusMainWindow, setDockBadge, setTaskbarBadge }: {
  mainWindow: () => BrowserWindow | null
  focusMainWindow: () => void
  setDockBadge: (count: number) => void
  setTaskbarBadge: (window: BrowserWindow, icon: NativeImage | null, label: string) => void
}) {
  let tray: Tray | null = null

  function trayIconPath(): string {
    const dir = join(app.getAppPath(), 'build-resources')
    if (process.platform === 'darwin') return join(dir, 'tray-iconTemplate.png')
    const tone = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    const ext = process.platform === 'win32' ? 'ico' : 'png'
    return join(dir, `tray-icon-${tone}.${ext}`)
  }

  function loadTrayIcon(): ReturnType<typeof nativeImage.createFromPath> {
    const iconPath = trayIconPath()
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error(`TRAY_ICON_MISSING: ${iconPath}`)
    return icon
  }

  function buildTrayMenu(): Menu {
    const labels = hostCopy().tray
    return Menu.buildFromTemplate([
      {
        label: labels.show,
        click: () => focusMainWindow(),
      },
      { type: 'separator' },
      {
        label: labels.quit,
        click: () => app.quit(),
      },
    ])
  }

  function refreshTrayChrome(): void {
    if (!tray) return
    tray.setToolTip(hostCopy().tray.tooltip)
    // owner 2026-09-05 定调:托盘就是系统原生菜单「打开 / 退出」,左右键都弹它;❌ 自定义面板窗口(做过两版都被砍)。
    tray.setContextMenu(buildTrayMenu())
  }

  /**
   * @@@5295 托盘数字角标（参考微信）。
   *
   * 角标数 = **未读聊天消息**,与会话列表上那些未读数(免打扰的除外)逐条对得上账。
   * ❌ 别再把会话页的「做完未读」加进来(#6433,owner 2026-09-24「我们只算消息聊天未读消息吧」):
   * agent 被聊天消息唤醒、回完话,同一件事在聊天侧已经算过一次;任务侧那个数在应用里又没有
   * 任何一处显示总数 ⇒ 角标就成了一个用户对不上账、只涨不落的数。
   */
  let unreadChatMessages = 0
  let trayBadgeEnabled = true

  function applyUnreadBadge(): void {
    const total = trayBadgeEnabled ? unreadChatMessages : 0
    const label = formatBadgeCount(total)

    if (process.platform === 'darwin') {
      // 菜单栏图标是 template 图(单色,系统按明暗自己反相),往里画红块会被压成黑方块 ⇒
      // mac 用原生的 setTitle 在图标旁写文本。Dock 角标照旧走 app.setBadgeCount。
      setDockBadge(total)
      tray?.setTitle(label)
      return
    }
    tray?.setImage(badgedTrayIcon(total))
    if (process.platform !== 'win32') return
    const window = mainWindow()
    if (window && !window.isDestroyed()) {
      // 任务栏 overlay:Windows 上用户多数时间看的是任务栏而不是托盘区。
      // ⚠️ 喂进去的必须是**只有角标**的图 —— overlay 是叠在应用图标上的,喂托盘图进去
      // 任务栏上就是两只鸟拼在一起(#5929,owner 实机照片 + win-dev 复现)。见 tray-badge.ts。
      setTaskbarBadge(window, label ? overlayBadgeIcon(label) : null, label || '')
    }
  }

  /** 任务栏 overlay 图:透明底 + 红圆角标,❌ 不含咕咕鸟(它已经是任务栏按钮的底图了)。 */
  function overlayBadgeIcon(label: string): ReturnType<typeof nativeImage.createFromBitmap> {
    const size = OVERLAY_BADGE_SIZE
    return nativeImage.createFromBitmap(buildOverlayBadgeBitmap(label, size), {
      width: size,
      height: size,
    })
  }

  /** 把角标画进托盘图标。0 时原样返回底图 —— 干净退回,❌ 不留一个画着 0 的圈。 */
  function badgedTrayIcon(count: number): ReturnType<typeof nativeImage.createFromPath> {
    const base = loadTrayIcon()
    const label = formatBadgeCount(count)
    if (!label) return base
    const { width, height } = base.getSize()
    if (width === 0 || height === 0) return base
    const bitmap = base.toBitmap()
    paintBadgeOnBitmap(bitmap, width, height, label)
    return nativeImage.createFromBitmap(bitmap, { width, height })
  }

  function startTray(): void {
    // @@@tray-icon-blank — 图标按 app 根解析(`app.getAppPath()`:开发态=仓库根,打包=Resources/app),
    // ❌ 别再按 `__dirname/../build-resources` 拼:main.js 在 apps/desktop/dist-electron/ 下,那条路指向不存在的
    // apps/desktop/build-resources/,于是 nativeImage 静默给空图 → 所有 mac 用户的菜单栏挂着一个透明空槽(owner 实机圈出)。
    // 空图直接抛,别再静默。资源规格见 scripts/build/gen-tray-icons.py:mac 模板图 16 + @2x 32(文件名以 Template
    // 结尾,系统按亮/暗/毛玻璃自己着色);Windows ICO / Linux PNG 各出黑白两套,按系统深浅色换。
    tray = new Tray(loadTrayIcon())
    refreshTrayChrome()
    applyUnreadBadge()
    // mac 上装了 contextMenu 之后左键就是弹菜单,这个 click 只对 Windows / Linux 生效(左键直接把窗口拉起来)。
    tray.on('click', () => {
      focusMainWindow()
    })
    nativeTheme.on('updated', () => {
      // @@@5295 换深浅色要重画的是**带角标的**那张图,直接 loadTrayIcon() 会把角标抹掉。
      if (tray && process.platform !== 'darwin') applyUnreadBadge()
    })
  }

  function setTrayBadgeEnabled(enabled: boolean): void {
    if (trayBadgeEnabled !== enabled) {
      trayBadgeEnabled = enabled
      applyUnreadBadge()
    }
  }

  return {
    startTray, refreshTrayChrome, applyUnreadBadge, setTrayBadgeEnabled,
    currentTray: () => tray,
    setUnreadChatMessages: (count: number) => { unreadChatMessages = count },
  }
}
