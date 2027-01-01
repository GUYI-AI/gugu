import { app, BrowserWindow, type WebContents } from 'electron'
import { windowControls } from './mac-native'
import { embedderOf } from './view-page-host'

/**
 * @@@page-fullscreen — a page asks for fullscreen (a video's own button, in an App's page or an in-app browser tab):
 * the page fills the window, and the window fills the screen, as in a browser. Leaving puts both back.
 *
 * Electron would resize the window itself, inside the same call that tells the renderers the page's new state; on
 * macOS that resize is an animated transition, and a renderer told anything while it runs is told "still fullscreen"
 * (`IsFullscreenForTabOrPending` counts the transition). Nobody tells the window's own page again once it ends: after
 * an App's video left fullscreen, gugu's page kept the App's `<webview>` as its fullscreen element — the App covered
 * the whole window, and Esc / `exitFullscreen()` had nothing left to undo.
 *
 * So every window and every page that can go fullscreen carries `PAGE_FULLSCREEN_PREFERENCES` (Electron no longer
 * touches the window), and the window follows the page here, after the page's state has settled. The window is put
 * back only if it was the page that put it in fullscreen: one the person had made fullscreen stays so.
 *
 * On macOS the window fills the screen where it is (simple fullscreen) instead of moving to a Space of its own. That move
 * is a ~600 ms animation cross-fading snapshots taken around the page's own switch: the fullscreen video gives way to
 * the whole app and comes back, on the way in and on the way out.
 */
export const PAGE_FULLSCREEN_PREFERENCES = { disableHtmlFullscreenWindowResize: true } as const

/** Windows in fullscreen because a page asked for it. */
const filledForPage = new WeakSet<BrowserWindow>()

function windowOf(contents: WebContents): BrowserWindow | null {
  const embedder = embedderOf(contents)
  const win = embedder ? BrowserWindow.fromWebContents(embedder) : BrowserWindow.fromWebContents(contents)
  return win && !win.isDestroyed() ? win : null
}

function fill(win: BrowserWindow, on: boolean): void {
  if (process.platform !== 'darwin') return win.setFullScreen(on)
  // @@@simple-fullscreen-restore — leaving simple fullscreen puts the window at the frame Electron last recorded.
  // Entering never records it (Electron 45 marks the window simple-fullscreen before asking whether it is normal), and
  // a person resizing or zooming the window does not either: a window resized since launch came back at launch's size.
  // setBounds records the frame the window has now, whatever its state, so leaving goes straight back to it.
  if (on) win.setBounds(win.getBounds())
  win.setSimpleFullScreen(on)
  // @@@simple-fullscreen-pointer — both ways swap the window's style mask, after which AppKit delivers no mouse moves
  // if the pointer was over the window: the cursor keeps its shape and nothing hovers until the app is left and
  // returned to. Clicks and typing still arrive.
  windowControls<{ rebuildTrackingAreas(handle: Buffer): void }>(app).rebuildTrackingAreas(win.getNativeWindowHandle())
}

function followPage(contents: WebContents): void {
  // A guest and its embedder both report the change, the embedder first; the window moves once.
  // Simple fullscreen swaps the window's style mask and the window stays key, but no page keeps keyboard focus: Esc
  // reached nothing and could not leave. While the window is in it, each page that reports entering takes the focus
  // back, so the last one (the page that is fullscreen, a guest after its embedder) holds it; the page that put the
  // window back takes it on leaving. A window already in native fullscreen keeps its focus untouched.
  contents.on('enter-html-full-screen', () => {
    const win = windowOf(contents)
    if (!win) return
    if (!filledForPage.has(win) && !win.isFullScreen()) {
      filledForPage.add(win)
      fill(win, true)
    }
    if (process.platform === 'darwin' && win.isSimpleFullScreen()) contents.focus()
  })
  contents.on('leave-html-full-screen', () => {
    const win = windowOf(contents)
    if (!win || !filledForPage.delete(win)) return
    fill(win, false)
    if (process.platform === 'darwin') contents.focus()
  })
}

let installed = false

/** Before the first window, like every 'web-contents-created' rule (devtools-lock). */
export function installPageFullscreen(): void {
  if (installed) return
  installed = true
  app.on('web-contents-created', (_event, contents) => followPage(contents))
}
