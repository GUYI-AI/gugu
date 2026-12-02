import { BrowserWindow, dialog } from 'electron'
import { hostText } from '../shared/host-localization'
import { hostCopy } from './host-locale-store'
import type { CrashDialogChoice } from './renderer-crash-recovery'

/**
 * @@@window-tone — 主窗在网页内容画出来之前露出来的那块底色。
 *
 * 从前这里写死 `#111114`(深色),而**咕咕的默认主题是浅色**(见 index.html 的引导脚本与
 * `session/renderer/lib/theme/host-theme.ts` 的 `DEFAULT_PREFERENCE = 'light'`)⇒ 浅色用户每次
 * 启动、每次拖动窗口都会看到一块与产品无关的深色。
 *
 * 真值在渲染层(`<html data-theme>` 是它的唯一写入者),主进程**问不到**,所以:
 * 建窗时用上次记住的色调(首次启动 = 产品默认的浅色),渲染层一落属性就同步过来改写并记住。
 * ❌ 别拿 `nativeTheme.shouldUseDarkColors` 冒充它:那是系统外观,不是用户在咕咕里选的那一项。
 */
export const WINDOW_TONE_BG = { light: '#ffffff', dark: '#0f0f0f' } as const // = tokens.css --bg
type WindowTone = keyof typeof WINDOW_TONE_BG

interface MainWindowPresentationDeps {
  readonly mainWindow: BrowserWindow | null
  /** The active theme pack's colours as the renderer last reported them (`--em-background` = its `--bg`); none = default. */
  hostThemeColors: () => Record<string, string> | undefined
  IS_TEST_MODE: boolean
  readAppState: () => Record<string, unknown>
  writeAppState: (state: Record<string, unknown>) => void
  tellHostPresentationChanged: () => void
}

export function createMainWindowPresentation(deps: MainWindowPresentationDeps) {
  const { IS_TEST_MODE, readAppState, writeAppState, tellHostPresentationChanged, hostThemeColors } = deps

  function readWindowTone(): WindowTone {
    const saved = readAppState().windowTone
    return saved === 'dark' ? 'dark' : 'light'
  }

  /**
   * The colour a window shows where its page has not drawn: the theme's own `--bg` when a theme pack is active (its dark
   * `--bg` is not WINDOW_TONE_BG's, e.g. #0d1117), else the default tone's. A value Electron cannot take (a theme may write
   * `--bg` as any CSS) falls back to the tone's.
   */
  function windowBackground(): string {
    const bg = hostThemeColors()?.['--em-background']
    return bg && /^(#[0-9a-f]{3,8}|rgba?\([^)]*\))$/i.test(bg) ? bg : WINDOW_TONE_BG[readWindowTone()]
  }

  function syncWindowTone(value: unknown): void {
    const tone: WindowTone = value === 'dark' ? 'dark' : 'light'
    if (readWindowTone() !== tone) {
      writeAppState({ ...readAppState(), windowTone: tone })
      tellHostPresentationChanged()
    }
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowBackground())
  }

  // @@@6295 界面是否已开始加载 —— 启动链失败时「还有没有可挽救的界面」只看它:启动链开头就建了一个**隐藏、
  // 未加载**的主窗口(见 createWindow(false)),窗口在 ≠ 用户看得见。
  let mainWindowContentsRequested = false

  function loadMainWindowContents(): void {
    if (!deps.mainWindow || deps.mainWindow.isDestroyed()) return
    mainWindowContentsRequested = true
    // In dev mode, vite-plugin-electron sets VITE_DEV_SERVER_URL
    if (process.env.VITE_DEV_SERVER_URL) {
      deps.mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
      if (!IS_TEST_MODE && process.env.GUGU_DEVTOOLS === '1') {
        deps.mainWindow.webContents.openDevTools()
      }
    } else {
      // @@@gugu-app-scheme - 生产从自定义协议加载(见 registerSchemesAsPrivileged 注释);
      // renderer output 打包在 app root 的 dist/,由 whenReady 里的 protocol.handle 供给。
      deps.mainWindow.loadURL('gugu-app://app/index.html')
    }
  }

  /**
   * 连着崩到上限:当面问 —— 重新载入还是退出。窗口可能正收在托盘里,先让它露面:
   * ❌ 把对话框挂在看不见的窗口上,那等于没问,本机 agent 的令牌也一直签不出来。
   */
  async function askAfterRepeatedRendererCrashes(count: number): Promise<CrashDialogChoice> {
    if (!deps.mainWindow || deps.mainWindow.isDestroyed()) return 'no-window'
    deps.mainWindow.show()
    deps.mainWindow.focus()
    const copy = hostCopy().rendererCrash
    const { response } = await dialog.showMessageBox(deps.mainWindow, {
      type: 'error',
      message: copy.title,
      detail: hostText(copy.detail, { count: String(count) }),
      buttons: [copy.reload, copy.quit],
      defaultId: 0,
      // 退出会停掉所有本机 agent,必须明确点它 ⇒ ❌ 让 Esc 落到「退出」(不传 cancelId 时 Electron 44 就这么配:
      // dialog.ts 里 defaultId=0 ⇒ cancelId=1)。也 ❌ cancelId=0:mac 上它把默认按钮的回车换成 Esc,
      // 那颗按钮就不再是默认的,被排到左边,右边那颗主按钮变成「退出」(message_box_mac.mm;实测点右边 = 退出)。
      // -1 = 不绑 Esc:mac 上 Esc 什么都不做;Windows / Linux 关掉对话框回 -1,下面按「重新载入」算。
      cancelId: -1,
    })
    return response === 1 ? 'quit' : 'reload'
  }

  return {
    readWindowTone,
    windowBackground,
    syncWindowTone,
    loadMainWindowContents,
    askAfterRepeatedRendererCrashes,
    contentsRequested: () => mainWindowContentsRequested,
  }
}
