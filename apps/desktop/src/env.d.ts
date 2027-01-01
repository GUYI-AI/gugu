/// <reference types="vite/client" />

declare const __GUGU_BUILD_TAG__: string
/** The commit a release was built from (GUGU_BUILD_SHA); empty otherwise. */
declare const __GUGU_BUILD_SHA__: string
declare const __GUGU_TEST_NOTES__: string
/** vite.config.mts GUGU_TARGET: 'electron' for the desktop renderer, 'web' for the browser and phone builds. */
declare const __GUGU_TARGET__: 'electron' | 'web'
declare const __GUGU_CLOUD_COMPUTER_URL__: string

interface Window {
  electronAPI?: {
    // @@@task-fusion (#2802) — 任务页渲染层用的那几个成员。preload 早就暴露了它们
    // (contextBridge 里的 invoke / eventSend / eventOn / getPathForFile),
    // 这里是它们的**唯一**声明。
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    eventSend: (channel: string, data: unknown) => void
    eventOn: (channel: string, cb: (data: unknown) => void) => () => void
    getPathForFile: (file: File) => string
    selectDirectory: () => Promise<string | null>
    selectFile: () => Promise<string | null>
    checkForUpdates: () => Promise<unknown>
    updateState: () => Promise<unknown>
    downloadUpdate: () => Promise<unknown>
    installUpdate: () => Promise<unknown>
    /** @@@5758 更新说明由主进程代取 —— 渲染层 origin 跨源,下载站不发 CORS 头。 */
    fetchChangelog: () => Promise<unknown>
    getAppVersion: () => Promise<string>
    collectFeedback: (context: unknown, session: unknown) => Promise<unknown>
    getAgentCreationTools: () => Promise<unknown>
    writeClipboardText: (value: string) => Promise<boolean>
    recognizeStickerText?: (bytes: Uint8Array) => Promise<string | null>
    writeClipboardImage: (png: Uint8Array) => Promise<boolean>
    // 内联 import(...) 而不是顶部 import:这是全局声明文件,顶部 import 会把它变成模块,
    // `interface Window` 就不再是全局增补。写成字面量联合会跟 RendererCommandDomain 悄悄漂。
    rendererCmdResult: (
      domain: import('../shared/renderer-command-protocol').RendererCommandDomain,
      reqId: string,
      result: unknown
    ) => void
    rendererCmdReady: (
      domain: import('../shared/renderer-command-protocol').RendererCommandDomain
    ) => void
    setBadge: (count: number) => void
    /** @@@window-tone 渲染层把主题真值告诉主进程,主进程据此改写无边框窗口的底色。 */
    syncWindowTone?: (tone: 'light' | 'dark', themeColors?: Record<string, string>, ground?: string) => void
    relaunchApp: () => Promise<void>
    onAppForeground: (callback: () => void) => () => void
    subscribeHostCloudAnswers: (callback: (served: boolean) => void) => () => void
    subscribeAppActive: (callback: (active: boolean) => void) => () => void
    subscribeAppPresence: (callback: (present: boolean) => void) => () => void
    subscribeLocalDeviceIdentified: (callback: () => void) => () => void
    showNotification: (payload: { title: string; body?: string; chatId?: string | null }) => Promise<unknown>
    getLocalDeviceSelfSnapshot: () => Promise<unknown>
    commitAccountSignOut?: (ownerId: string) => Promise<{ cleanupFailed: string | null }>
    listPageSignIns?: () => Promise<import('../shared/account-process-mode').ListedPageSignIn[]>
    describePageSignIn?: (accountId: string, space: import('../shared/account-process-mode').PageSpace) => Promise<void>
    forgetPageSignIn?: (accountId: string) => Promise<void>
    lostPageSignIn?: (accountId: string, disabled?: boolean) => Promise<void>
    moveToPageSignIn?: (accountId: string, server: string | null, reviewed?: number | null) => Promise<void>
    arrivingPageSignIn?: () => string | null
    openPageSignIn?: (accountId: string) => Promise<{ access_token: string; refresh_token: string } | null>
    renewPageSignIn?: (accountId: string, tokens: { access_token: string; refresh_token: string }) => Promise<void>
    leavePageSignIn?: (next: unknown, reviewed?: number | null) => Promise<boolean>
    writeHumanAuthSession: (session: unknown) => Promise<void>
    onHumanAuthRenewal: (listener: (accessToken: string) => void) => () => void
    clearHumanAuthSession: (reason: 'signed-out' | 'lost') => Promise<void>
  }
  // @@@host-system-languages — 桌面宿主注入的真实系统语言列表(app.getPreferredSystemLanguages());
  // web/移动端为 undefined,那里 navigator.languages 本身就是系统语言。
  /** 「设置 → 聊天渠道 → 微信」;只有桌面版有(preload 暴露),web / 手机上没有。 */
  guguHostLocale?: {
    /** preload 加载时取好的快照,供首帧同步解析「跟随系统」。 */
    systemLanguages: readonly string[]
    /** 重新向 main 问一次(宿主语言运行期变化时用)。 */
    readSystemLanguages?: () => readonly string[]
  }
  // @@@822 frameless 桌面窗口控制桥，Web 下为 undefined。
  desktopWindow?: {
    minimize: () => void
    maximize: () => void
    close: () => void
    /** Quit the app (File → Exit). close() only hides the window to the tray. */
    quit: () => void
    /** Synchronous: the first frame draws the right maximize / restore glyph. */
    isMaximizedSync: () => boolean
    /** Windows 标题栏菜单的编辑 / 缩放 / 全屏命令(清单见 electron/window-menu-commands.ts)。 */
    runMenuCommand?: (command: import('../shared/window-menu-commands').WindowMenuCommand) => void
    setSidebarProgress?: (progress: number) => void
    getChromeLabels?: () => {
      minimize: string
      maximize: string
      restore: string
      close: string
    }
    onChromeLabelsChange?: (callback: (labels: {
      minimize: string
      maximize: string
      restore: string
      close: string
    }) => void) => () => void
    onMaximizedChange: (callback: (maximized: boolean) => void) => () => void
  }
}
