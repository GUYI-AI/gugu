import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ x: 100, y: 60, width: 1100, height: 800, manage: vi.fn(), saveState: vi.fn() }))
vi.mock('electron-window-state', () => ({ default: () => store }))
const { manageMainWindowState, openMainWindowState, saveMainWindowState } = await import('./main-window-state')

/** The window as Electron reads it; simple fullscreen (a page's fullscreen) reads as maximized. */
function window(maximized = false) {
  const win = Object.assign(new EventEmitter(), {
    destroyed: false, maximized, simple: false, bounds: { x: 100, y: 60, width: 1100, height: 800 },
    isDestroyed: () => win.destroyed,
    isSimpleFullScreen: () => win.simple,
    isMaximized: () => win.maximized || win.simple,
    isMinimized: () => false,
    getBounds: () => (win.simple ? { x: 0, y: 0, width: 1920, height: 1080 } : win.bounds),
  })
  manageMainWindowState(openMainWindowState({ defaultWidth: 1280, defaultHeight: 900 }), win as never)
  return win
}

/** What the store was asked to write: the window it reads the bounds and states from. */
function saved() {
  const [win] = store.saveState.mock.lastCall as [{ getBounds?: () => unknown; isMaximized: () => boolean; isFullScreen?: () => boolean }]
  return win
}

beforeEach(() => vi.clearAllMocks())

it('writes the window state when asked, since quitting never closes the window', () => {
  const win = window()
  expect(store.manage).toHaveBeenCalledWith(win)
  saveMainWindowState()
  expect(store.saveState).toHaveBeenCalledOnce()
  expect(saved()).toBe(win)
})

it('writes nothing for a window already destroyed', () => {
  const win = window()
  win.destroyed = true
  saveMainWindowState()
  expect(store.saveState).not.toHaveBeenCalled()
})

it('saves a normal window in a page’s fullscreen as the normal window it was, not maximized', () => {
  const win = window()
  win.simple = true
  win.emit('resize')
  saveMainWindowState()
  expect(saved().isMaximized()).toBe(false)
  expect(saved().isFullScreen?.()).toBe(false)
  expect(saved().getBounds?.()).toEqual({ x: 100, y: 60, width: 1100, height: 800 })
})

it('saves a maximized window in a page’s fullscreen as maximized', () => {
  const win = window(true)
  win.simple = true
  win.emit('resize')
  saveMainWindowState()
  expect(saved().isMaximized()).toBe(true)
})

it('follows the maximized state the person sets outside fullscreen', () => {
  const win = window(true)
  win.maximized = false
  win.emit('resize')
  win.simple = true
  win.emit('resize')
  saveMainWindowState()
  expect(saved().isMaximized()).toBe(false)
})

// The store samples 100 ms after the last move or resize; a page can go fullscreen sooner than that.
it('saves the size the person gave the window just before a page went fullscreen', () => {
  const win = window()
  win.bounds = { x: 100, y: 60, width: 920, height: 700 }
  win.emit('resize')
  win.simple = true
  win.emit('resize')
  saveMainWindowState()
  expect(saved().getBounds?.()).toEqual({ x: 100, y: 60, width: 920, height: 700 })
  expect(saved().isMaximized()).toBe(false)
})

it('saves the display the window was moved to just before a page went fullscreen', () => {
  const win = window()
  win.bounds = { x: 2020, y: 60, width: 1100, height: 800 }
  win.emit('move')
  win.simple = true
  win.emit('move')
  saveMainWindowState()
  expect(saved().getBounds?.()).toEqual({ x: 2020, y: 60, width: 1100, height: 800 })
})
