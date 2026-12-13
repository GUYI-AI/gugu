import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ x: 100, y: 60, width: 1100, height: 800, manage: vi.fn(), saveState: vi.fn() }))
vi.mock('electron-window-state', () => ({ default: () => store }))
const { manageMainWindowState, openMainWindowState, saveMainWindowState } = await import('./main-window-state')

/** The window as Electron reads it; simple fullscreen (a page's fullscreen) reads as maximized. */
function window(maximized = false) {
  const win = Object.assign(new EventEmitter(), {
    destroyed: false, maximized, simple: false,
    isDestroyed: () => win.destroyed,
    isSimpleFullScreen: () => win.simple,
    isMaximized: () => win.maximized || win.simple,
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
