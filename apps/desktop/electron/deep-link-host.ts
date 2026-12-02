import { app, dialog, type BrowserWindow } from 'electron'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
import { isOAuthCallback } from '../shared/oauth-callback'
import { isTeamInvitationLink } from '../shared/team-invitation-link'
import { OpenedLinkMailbox } from './opened-link-mailbox'
import { hostCopy } from './host-locale-store'
import { hostText } from '../shared/host-localization'
import { createLogger } from './lib/logger'

/** The bridge's own export, so its link outcome is the one the compiler checks (see EmdashBridgeModule in main.ts). */
type EmdashLinkOpener = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'openEmdashLink'>

/** What the deep-link handling reads from main.ts, each at the moment it read it there. */
export interface DeepLinkHostDeps {
  /** main.ts's `mainWindow` (a reassigned let). */
  mainWindow: () => BrowserWindow | null
  /** main.ts's `emdashBridge` (a let declared after the call, set once the session-page module loads). */
  emdashBridge: () => EmdashLinkOpener | null
  focusMainWindow: () => void
}

export interface DeepLinkHost {
  GUGU_LINK_SCHEME: string
  openedLinks: OpenedLinkMailbox
  flushPendingGuguLinks: () => void
}

/**
 * #6387 Links the OS hands this app: the second-instance and open-url listeners, the opened-links mailbox of the main
 * renderer, and the queue held until the session-page host is up. main.ts calls this once at module load, before app
 * ready, where this code stood.
 */
export function installDeepLinkHost(deps: DeepLinkHostDeps): DeepLinkHost {
  const { focusMainWindow } = deps

  app.on('second-instance', (_event, argv) => {
    // A re-launch while running (e.g. `open -a 咕咕`, double-click) hits this instead of starting a new
    // process — bring the hidden-to-tray window back.
    focusMainWindow()
    // #6387 Windows / Linux 上点一条咕咕链接 = 系统用链接当参数再启动一次咕咕,链接就在 argv 里。
    const link = argv.find((arg) => arg.startsWith(`${GUGU_LINK_SCHEME}://`))
    if (link) handleGuguLink(link)
  })

  // #6387 macOS 把链接交给 open-url(冷启动时也是,所以要在 ready 之前就挂上)。
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleGuguLink(url)
  })

  /**
   * #6387 这个版本认的链接前缀:正式版 gugu://,Beta gugu-beta://,源码起的开发版 gugu-dev://。
   * 与 electron-builder.cjs 的 protocols、扩展侧 linkTo 用的是同一条规则(core 的 linkScheme.mjs)。
   */
  const GUGU_LINK_SCHEME = guguLinkScheme({ tier: process.env.GUGU_TIER, devLaunch: Boolean(process.defaultApp) })
  // Every link the OS hands this app is also shown to the main renderer (its opened-links stream: login takes the OAuth
  // callbacks, the product watches every link). Opening a link stays here (handleGuguLink).
  const openedLinks = new OpenedLinkMailbox(() => {
    const mainWindow = deps.mainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('opened-links:available')
  })
  // A cold Windows/Linux link must reach the renderer even if the session-page host cannot boot.
  const coldOpenedLink = process.argv.find((arg) => arg.startsWith(`${GUGU_LINK_SCHEME}://`))
  if (coldOpenedLink) openedLinks.push(coldOpenedLink)
  /** 会话页后端还没起来时到的链接,起来后按到达顺序处理。 */
  const pendingGuguLinks: string[] = []
  let guguLinksReady = false

  function handleGuguLink(url: string): void {
    if (!url.startsWith(`${GUGU_LINK_SCHEME}://`)) return
    openedLinks.push(url)
    if (isOAuthCallback(url) || isTeamInvitationLink(url)) {
      focusMainWindow()
      return
    }
    if (!guguLinksReady || !deps.emdashBridge()) {
      pendingGuguLinks.push(url)
      return
    }
    focusMainWindow()
    void deps.emdashBridge()!.openEmdashLink(url).then(
      (outcome) => {
        if (outcome.kind !== 'failed') return
        // 人点了链接、在等:打不开要当面说清为什么,❌ 只记日志。
        const copy = hostCopy().extensionLinks
        const template = {
          'not-installed': copy.notInstalled,
          disabled: copy.disabled,
          'no-such-tab': copy.noSuchTab,
          'no-session': copy.noSession,
          'open-failed': copy.openFailed,
        }[outcome.reason]
        const detail = hostText(template, { name: outcome.name, detail: outcome.detail ?? '' })
        const options = { type: 'warning' as const, message: copy.title, detail }
        const mainWindow = deps.mainWindow()
        void (mainWindow && !mainWindow.isDestroyed()
          ? dialog.showMessageBox(mainWindow, options)
          : dialog.showMessageBox(options))
      },
      (error: unknown) => {
        createLogger('extension-link').error({ err: error, url }, 'opening an extension link failed')
      },
    )
  }

  function flushPendingGuguLinks(): void {
    guguLinksReady = true
    // Windows / Linux 冷启动:链接是这一次启动的参数。
    const coldStart = process.argv.find((arg) => arg.startsWith(`${GUGU_LINK_SCHEME}://`))
    if (coldStart && !isOAuthCallback(coldStart) && !isTeamInvitationLink(coldStart)) pendingGuguLinks.push(coldStart)
    for (const url of pendingGuguLinks.splice(0)) handleGuguLink(url)
  }

  return { GUGU_LINK_SCHEME, openedLinks, flushPendingGuguLinks }
}

export function registerDefaultDesktopProtocol(scheme: string, isTestMode: boolean): void {
  // @@@deeplink-register - Packaged builds declare gugu:// via electron-builder `protocols`
  // #6387 前缀按版本区分(见 scheme):同机的正式版、Beta、开发版各认各的链接。
  if (!isTestMode) {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        // The app path, not `resolve(argv[1])`: the working directory is userData by now (@@@app-cwd).
        app.setAsDefaultProtocolClient(scheme, process.execPath, [app.getAppPath()])
      }
    } else {
      app.setAsDefaultProtocolClient(scheme)
    }
  }
}
