import { app, dialog, type BrowserWindow } from 'electron'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
import { isOAuthCallback } from '../shared/oauth-callback'
import { isTeamInvitationLink } from '../shared/team-invitation-link'
import { OpenedLinkMailbox } from './opened-link-mailbox'
import { hostCopy } from './host-locale-store'
import { hostText } from '../shared/host-localization'
import { createLogger } from './lib/logger'

// Take the bridge’s own export so its actual link outcome type is checked.
type EmdashLinkOpener = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'openEmdashLink'>

/** Read the window and bridge on demand; both can be replaced by the host. */
export interface DeepLinkHostDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null; emdashBridge: EmdashLinkOpener | null }>
  focusMainWindow: () => void
}

export interface DeepLinkHost {
  GUGU_LINK_SCHEME: string
  openedLinks: OpenedLinkMailbox
  flushPendingGuguLinks: () => void
}

/** #6387 Install OS link handlers before `ready` and queue links until the session host starts. */
export function installDeepLinkHost(deps: DeepLinkHostDeps): DeepLinkHost {
  const { focusMainWindow } = deps

  app.on('second-instance', (_event, argv) => {
    // Relaunching an existing instance also brings its hidden-to-tray window back.
    focusMainWindow()
    // Windows and Linux pass OS links in argv.
    const link = argv.find((arg) => arg.startsWith(`${GUGU_LINK_SCHEME}://`))
    if (link) handleGuguLink(link)
  })

  // macOS also emits open-url on cold start.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleGuguLink(url)
  })

  // Use the same version-specific scheme as the packaged protocol and App links.
  const GUGU_LINK_SCHEME = guguLinkScheme({ tier: process.env.GUGU_TIER, devLaunch: Boolean(process.defaultApp) })
  // The renderer's opened-links stream carries OS links, including OAuth callbacks.
  const openedLinks = new OpenedLinkMailbox(() => {
    const mainWindow = deps.state.mainWindow
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('opened-links:available')
  })
  // A cold Windows/Linux link must reach the renderer even if the session-page host cannot boot.
  const coldOpenedLink = process.argv.find((arg) => arg.startsWith(`${GUGU_LINK_SCHEME}://`))
  if (coldOpenedLink) openedLinks.push(coldOpenedLink)
  const pendingGuguLinks: string[] = []
  let guguLinksReady = false

  function handleGuguLink(url: string): void {
    if (!url.startsWith(`${GUGU_LINK_SCHEME}://`)) return
    openedLinks.push(url)
    if (isOAuthCallback(url) || isTeamInvitationLink(url)) {
      focusMainWindow()
      return
    }
    if (!guguLinksReady || !deps.state.emdashBridge) {
      pendingGuguLinks.push(url)
      return
    }
    focusMainWindow()
    void deps.state.emdashBridge!.openEmdashLink(url).then(
      (outcome) => {
        if (outcome.kind !== 'failed') return
        // 人点了链接、在等:打不开要当面说清为什么,❌ 只记日志。
        const copy = hostCopy().appLinks
        const template = {
          'not-installed': copy.notInstalled,
          disabled: copy.disabled,
          'no-such-tab': copy.noSuchTab,
          'no-session': copy.noSession,
          'open-failed': copy.openFailed,
        }[outcome.reason]
        const detail = hostText(template, { name: outcome.name, detail: outcome.detail ?? '' })
        const options = { type: 'warning' as const, message: copy.title, detail }
        const mainWindow = deps.state.mainWindow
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
  // @@@deeplink-register #6387 Electron-builder also declares the scheme, so installed tiers on one machine handle their own links.
  if (isTestMode) return
  if (!process.defaultApp) {
    app.setAsDefaultProtocolClient(scheme)
  } else if (process.argv.length >= 2) {
    // Use getAppPath(). Resolving argv[1] here uses the userData working directory (@@@app-cwd).
    app.setAsDefaultProtocolClient(scheme, process.execPath, [app.getAppPath()])
  }
}
