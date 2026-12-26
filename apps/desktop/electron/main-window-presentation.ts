import { BrowserWindow, dialog } from 'electron'
import { hostText } from '../shared/host-localization'
import { windowAppearance } from './foundation/window-appearance'
import { hostCopy } from './host-locale-store'
import type { CrashDialogChoice } from './renderer-crash-recovery'

// @@@window-tone Paint the last known renderer tone before the page draws. First launch uses the light default.
// ❌ Keep renderer theme authoritative. Using the system appearance, or the old hardcoded dark background, flashes the wrong color on launch or resize for users with a light app theme.
export const WINDOW_TONE_BG = { light: '#e9edf4', dark: '#141821' } as const // = tokens.css --ground-base
type WindowTone = keyof typeof WINDOW_TONE_BG

interface MainWindowPresentationDeps {
  state: Readonly<{ mainWindow: BrowserWindow | null; hostGround: string | undefined }>
  IS_TEST_MODE: boolean
  readAppState: () => Record<string, unknown>
  writeAppState: (state: Record<string, unknown>) => void
  tellHostPresentationChanged: () => void
}

export function createMainWindowPresentation(deps: MainWindowPresentationDeps) {
  const { IS_TEST_MODE, readAppState, writeAppState, tellHostPresentationChanged, state } = deps

  // An account's process of the desktop is told its window's (foundation/window-appearance.ts); the window keeps its own.
  const readWindowTone = (): WindowTone => (windowAppearance()?.dark ?? readAppState().windowTone === 'dark') ? 'dark' : 'light'

  // The window's ground (tokens.css --ground-base) as the page last told it: a theme pack has its own. Before the page
  // speaks, and for a value Electron cannot use, the default ground of the saved tone.
  function windowBackground(): string {
    const ground = state.hostGround
    return ground && /^#[0-9a-f]{6}$/i.test(ground) ? ground : WINDOW_TONE_BG[readWindowTone()]
  }

  function syncWindowTone(value: unknown): void {
    const tone: WindowTone = value === 'dark' ? 'dark' : 'light'
    if (readWindowTone() !== tone) {
      writeAppState({ ...readAppState(), windowTone: tone })
      tellHostPresentationChanged()
    }
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowBackground())
  }

  // @@@6295 A hidden window alone cannot recover a startup failure; track when navigation starts.
  let mainWindowContentsRequested = false

  function loadMainWindowContents(): void {
    if (!state.mainWindow || state.mainWindow.isDestroyed()) return
    mainWindowContentsRequested = true
    const devUrl = process.env.VITE_DEV_SERVER_URL
    state.mainWindow.loadURL(devUrl || 'gugu-app://app/index.html')
    if (devUrl && !IS_TEST_MODE && process.env.GUGU_DEVTOOLS === '1') state.mainWindow.webContents.openDevTools()
  }

  // Reveal a window hidden in the tray before asking whether to reload or quit.
  // A prompt attached while the window stays hidden can leave recovery blocked and local agents unable to get tokens.
  async function askAfterRepeatedRendererCrashes(count: number): Promise<CrashDialogChoice> {
    if (!state.mainWindow || state.mainWindow.isDestroyed()) return 'no-window'
    state.mainWindow.show()
    state.mainWindow.focus()
    const copy = hostCopy().rendererCrash
    const { response } = await dialog.showMessageBox(state.mainWindow, {
      type: 'error',
      message: copy.title,
      detail: hostText(copy.detail, { count: String(count) }),
      buttons: [copy.reload, copy.quit],
      defaultId: 0,
      // Electron 44 defaults Esc to Quit when defaultId=0; cancelId=0 also steals the default
      // button on Mac and leaves Quit in the usual primary position. With -1, Esc is unbound
      // on Mac and a dismissed dialog on Windows/Linux maps to Reload.
      // ❌ Do not default cancelId or set it to 0: Electron 44 can route Esc to Quit, or on macOS move Reload off the default button and put Quit on the right. Quit stops local agents.
      cancelId: -1,
    })
    return response === 1 ? 'quit' : 'reload'
  }

  return { readWindowTone, windowBackground, syncWindowTone, loadMainWindowContents, askAfterRepeatedRendererCrashes,
    contentsRequested: () => mainWindowContentsRequested }
}
