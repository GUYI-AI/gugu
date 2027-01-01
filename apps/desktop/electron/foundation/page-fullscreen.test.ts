import { EventEmitter } from 'node:events'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

type Rect = { x: number; y: number; width: number; height: number }
const SCREEN: Rect = { x: 0, y: 0, width: 1920, height: 1080 }
const ZOOMED: Rect = { x: 0, y: 25, width: 1920, height: 1055 }

/**
 * A macOS window as Electron 45 keeps it (shell/browser/native_window_mac.mm): leaving simple fullscreen goes back to
 * `original_frame_`. Entering means to record it for a normal window, but marks the window simple-fullscreen first,
 * and simple fullscreen is not normal: it never records. `setBounds` always records; a person dragging or zooming
 * the window does not.
 */
class MacWindow {
  frame: Rect = { x: 320, y: 30, width: 1280, height: 900 }
  original: Rect = { ...this.frame }
  zoomed = false
  simple = false
  isDestroyed = () => false
  isFullScreen = () => false
  isSimpleFullScreen = () => this.simple
  isMaximized = () => this.zoomed && !this.simple
  getBounds = () => ({ ...this.frame })
  setBounds = (bounds: Rect) => { this.frame = { ...bounds }; this.original = { ...this.frame } }
  setSimpleFullScreen = (on: boolean) => {
    if (on && !this.simple) {
      this.simple = true
      this.frame = { ...SCREEN }
    } else if (!on && this.simple) {
      this.simple = false
      this.frame = { ...this.original }
    }
  }
  setFullScreen = vi.fn()
  getNativeWindowHandle = () => Buffer.alloc(8)
  /** The person drags the window's edge. */
  drag = (bounds: Rect) => { this.frame = { ...bounds }; this.zoomed = false }
  /** The person double-clicks the title bar. */
  zoom = () => { this.frame = { ...ZOOMED }; this.zoomed = true }
}

const env = vi.hoisted(() => ({ created: [] as ((event: unknown, contents: unknown) => void)[], window: null as unknown, rebuilt: [] as boolean[] }))
vi.mock('./mac-native', () => ({
  windowControls: () => ({ rebuildTrackingAreas: () => env.rebuilt.push((env.window as MacWindow).simple) }),
}))
vi.mock('electron', () => ({
  app: { on: (_name: string, listener: (event: unknown, contents: unknown) => void) => env.created.push(listener) },
  BrowserWindow: { fromWebContents: () => env.window },
}))
const { installPageFullscreen } = await import('./page-fullscreen')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
Object.defineProperty(process, 'platform', { value: 'darwin' })
afterAll(() => Object.defineProperty(process, 'platform', platform))
installPageFullscreen()

let win: MacWindow
let page: EventEmitter & { focus: () => void }
beforeEach(() => {
  env.rebuilt = []
  win = new MacWindow()
  env.window = win
  page = Object.assign(new EventEmitter(), { focus: vi.fn() })
  for (const listener of env.created) listener({}, page)
})

function videoFullscreen(): Rect {
  const before = win.getBounds()
  page.emit('enter-html-full-screen')
  expect(win.getBounds()).toEqual(SCREEN)
  page.emit('leave-html-full-screen')
  return before
}

it('puts a normal window back where it was', () => {
  const before = videoFullscreen()
  expect(win.getBounds()).toEqual(before)
})

it('puts a window the person resized back at that size', () => {
  win.drag({ x: 100, y: 60, width: 1500, height: 980 })
  const before = videoFullscreen()
  expect(win.getBounds()).toEqual(before)
})

it('puts a zoomed window back zoomed, not at the frame it had before it was zoomed', () => {
  win.drag({ x: 0, y: 25, width: 960, height: 1055 })
  win.zoom()
  const before = videoFullscreen()
  expect(win.getBounds()).toEqual(before)
  expect(win.isMaximized()).toBe(true)
})

it('restores pointer tracking after each change of the window, going in and coming out', () => {
  videoFullscreen()
  expect(env.rebuilt).toEqual([true, false])
})
