import { app, type BrowserWindow } from 'electron'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
import { setRelaunchArgs } from './desktop-relaunch'
import { createLogger } from './lib/logger'
import { writeAppImageDesktopEntry } from './linux-appimage-desktop-entry'
import { OpenedLinkMailbox } from './opened-link-mailbox'

/** Read the window on demand; the host can replace it. */
interface DeepLinkHostDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null }>
  focusMainWindow: () => void
  /** A link the last run handed over (own-server-host.ts). */
  handedOver?: string
}

/**
 * #6387 Install OS link handlers before `ready`. The main window's page opens every link (AppMenuEvents): it asks the
 * account's session host, which is another process when accounts run in their own, and waits for it.
 */
export function installDeepLinkHost({ state, focusMainWindow, handedOver }: DeepLinkHostDeps) {
  // Use the same version-specific scheme as the packaged protocol and App links.
  const GUGU_LINK_SCHEME = guguLinkScheme({ tier: process.env.GUGU_TIER, devLaunch: Boolean(process.defaultApp) })
  const isGuguLink = (value: string) => value.startsWith(`${GUGU_LINK_SCHEME}://`)
  const openedLinks = new OpenedLinkMailbox(() => {
    const { mainWindow } = state
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('opened-links:available')
  })

  // Windows and Linux pass OS links in argv: of this start, or of a second one.
  for (const link of process.argv.filter(isGuguLink)) openedLinks.push(link)
  if (handedOver && isGuguLink(handedOver)) openedLinks.push(handedOver)
  app.on('second-instance', (_event, argv) => {
    // Relaunching an existing instance also brings its hidden-to-tray window back.
    focusMainWindow()
    const link = argv.find(isGuguLink)
    if (link) openedLinks.push(link)
  })

  // macOS also emits open-url on cold start.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (!isGuguLink(url)) return
    focusMainWindow()
    openedLinks.push(url)
  })

  // The link this start was made with would be opened a second time; one not opened yet goes along.
  // Keep the `--`: on Windows Electron refuses to start when anything follows a link, a second link too, unless it stands before them.
  setRelaunchArgs(() => [...process.argv.slice(1).filter(arg => arg !== '--' && !isGuguLink(arg)), '--', ...openedLinks.unopened()])
  return { GUGU_LINK_SCHEME, openedLinks }
}

export function registerDefaultDesktopProtocol(scheme: string, isTestMode: boolean): void {
  // @@@deeplink-register #6387 Electron-builder also declares the scheme, so installed tiers on one machine handle their own links.
  if (isTestMode) return
  if (!process.defaultApp) {
    // Linux only registers a handler that has a desktop entry, so an AppImage writes its own first.
    if (process.platform === 'linux') {
      try {
        writeAppImageDesktopEntry(process)
      } catch (error) {
        createLogger('deep-link').error({ err: error }, 'no desktop entry written: gugu links will not open this AppImage')
      }
    }
    app.setAsDefaultProtocolClient(scheme)
  } else if (process.argv.length >= 2) {
    // Use getAppPath(). Resolving argv[1] here uses the userData working directory (@@@app-cwd).
    app.setAsDefaultProtocolClient(scheme, process.execPath, [app.getAppPath()])
  }
}
