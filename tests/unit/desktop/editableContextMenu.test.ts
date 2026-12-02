// @vitest-environment jsdom
import type { App, BrowserWindow, ContextMenuParams, WebContents, WebFrameMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerFileViewerMenus } from '../../../apps/desktop/electron/file-viewer-context-menu'
import { captureEditableContext } from '../../../apps/desktop/electron/session/main/core/context-menu/editable-context-menu'
import type { ContentMenuEntry } from '@/session/shared/content-context-menu'
import { CONTENT_MENU_EVENT } from '@gugu/session-shared/content-menu'
import { FILE_VIEWER_ATTRIBUTE, FILE_VIEWER_MENU_EVENT } from '../../../apps/desktop/src/session/shared/preview/file-viewer-menu'

const showMenu = vi.hoisted(() => vi.fn())
vi.mock('../../../apps/desktop/electron/session/main/core/context-menu/content-context-menu', () => ({ showContentContextMenu: showMenu }))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: (contents: { owner: BrowserWindow }) => contents.owner },
  clipboard: {},
}))
const labels = { undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', comment: 'Comment', paste: 'Paste', selectAll: 'Select All', quoteFile: 'Quote File' }
const originalHitTest = document.elementFromPoint
afterEach(() => {
  document.body.replaceChildren()
  document.elementFromPoint = originalHitTest
  getSelection()?.removeAllRanges()
  showMenu.mockReset()
})

function source() {
  const target = document.createElement('input'), other = document.createElement('input')
  document.body.append(target, other)
  target.value = 'alpha beta gamma'
  target.focus()
  target.setSelectionRange(6, 10, 'forward')
  document.elementFromPoint = () => target
  const frame = { isDestroyed: () => false, executeJavaScript: vi.fn(async (script: string) => Function(`return ${script}`)()) } as unknown as WebFrameMain
  const paste = vi.fn(() => {
    expect(document.activeElement).toBe(target)
    expect([target.selectionStart, target.selectionEnd]).toEqual([6, 10])
  })
  const contents = { mainFrame: frame, isDestroyed: () => false, focus: vi.fn(), paste } as unknown as WebContents
  Object.assign(contents, { owner: { webContents: contents } })
  return { target, other, frame, contents, paste }
}

function registeredViewerMenu(contents: WebContents, acceptsHost: (host: WebContents) => boolean) {
  let created!: (event: unknown, contents: WebContents) => void
  let contextMenu!: (event: unknown, params: ContextMenuParams) => void
  Object.assign(contents, { on: (_event: string, listener: typeof contextMenu) => { contextMenu = listener } })
  const report = vi.fn()
  registerFileViewerMenus(
    { on: (_event: string, listener: typeof created) => { created = listener } } as unknown as App,
    () => labels, report, acceptsHost,
  )
  created({}, contents)
  return { report, open: (params: ContextMenuParams) => contextMenu({}, params) }
}

describe('file viewer menu boundaries', () => {
  it('filters the host before trying to read the viewer frame', () => {
    const { contents, frame } = source()
    const host = { id: 71 } as WebContents
    Object.assign(contents, { hostWebContents: host })
    const acceptsHost = vi.fn(() => false)
    const menu = registeredViewerMenu(contents, acceptsHost)

    menu.open({ frame, x: 10, y: 20 } as ContextMenuParams)

    expect(acceptsHost).toHaveBeenCalledExactlyOnceWith(host)
    expect(frame.executeJavaScript).not.toHaveBeenCalled()
    expect(showMenu).not.toHaveBeenCalled()
    expect(menu.report).not.toHaveBeenCalled()
  })

  it('routes a reading-view quote to the captured viewer and skips clicks after it closes', async () => {
    const { contents, frame, target } = source()
    const viewer = document.createElement('div')
    viewer.setAttribute(FILE_VIEWER_ATTRIBUTE, 'reading-viewer')
    viewer.append(target)
    document.body.append(viewer)
    const requests: Array<{ action: string; requestId: string; viewerId?: string }> = []
    viewer.addEventListener(FILE_VIEWER_MENU_EVENT, (event) => { requests.push((event as CustomEvent).detail) })
    const menu = registeredViewerMenu(contents, () => true)

    menu.open({ frame, x: 10, y: 20, isEditable: false, linkURL: '', selectionText: '' } as ContextMenuParams)
    await vi.waitFor(() => expect(showMenu).toHaveBeenCalledOnce())

    const [[items, position]] = showMenu.mock.calls as Array<[ContentMenuEntry[], unknown]>
    expect(position).toMatchObject({ x: 10, y: 20 })
    expect(items.map(item => item.type === 'separator' ? 'separator' : item.id)).toEqual(['quote-file'])
    const [quote] = items
    if (!quote || quote.type === 'separator') throw new Error('Missing quote menu item')
    await quote.click?.()
    expect(requests.map(request => request.action)).toEqual(['snapshot', 'quote-file'])
    expect(requests[1]).toMatchObject({ requestId: requests[0]!.requestId, viewerId: 'reading-viewer' })

    Object.assign(contents, { isDestroyed: () => true })
    await quote.click?.()
    expect(requests).toHaveLength(2)
    expect(menu.report).not.toHaveBeenCalled()
  })
})

describe('editable content menus', () => {
  it('opens the shared menu for an unmarked input and restores its captured selection before host paste', async () => {
    const { target, contents, frame, other, paste } = source()
    const undo = vi.fn()
    const nativeUndo = vi.fn()
    Object.assign(contents, { undo: nativeUndo })
    target.addEventListener(CONTENT_MENU_EVENT, event => {
      if ((event as CustomEvent).detail.action === 'snapshot') (event as CustomEvent).detail.editorHistory = { undo: true, redo: false }
      else {
        expect(document.activeElement).toBe(target)
        undo()
        event.preventDefault()
      }
    })
    const opened = Promise.withResolvers<{ items: ContentMenuEntry[]; close: () => void }>()
    showMenu.mockImplementation((items: ContentMenuEntry[], _position: unknown, close: () => void) => opened.resolve({ items, close }))
    let created!: (event: unknown, contents: WebContents) => void
    let contextMenu!: (event: unknown, params: ContextMenuParams) => void
    Object.assign(contents, { on: (_event: string, listener: typeof contextMenu) => { contextMenu = listener } })
    registerFileViewerMenus({ on: (_event: string, listener: typeof created) => { created = listener } } as unknown as App, () => labels, error => { throw error }, () => true)
    created({}, contents)
    contextMenu({}, { frame, x: 10, y: 20, isEditable: true, selectionText: 'beta', editFlags: { canUndo: false, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true, canEditRichly: false } } as ContextMenuParams)
    const { items, close } = await opened.promise
    const edits = items.filter(item => item.type !== 'separator')
    expect(edits.map(item => item.id)).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
    expect(edits.find(item => item.id === 'undo')?.enabled).toBe(true)
    expect(edits.find(item => item.id === 'redo')?.enabled).toBe(false)
    other.focus()
    await edits.find(item => item.id === 'undo')?.click?.()
    expect(undo).toHaveBeenCalledOnce()
    expect(nativeUndo).not.toHaveBeenCalled()
    other.focus()
    await edits.find(item => item.id === 'paste')?.click?.()
    expect(paste).toHaveBeenCalledOnce()
    close()
  })

  it('focuses the embedding webview before restoring and editing a guest frame', async () => {
    const { contents, frame, other, paste } = source()
    const view = document.createElement('webview')
    const order: string[] = []
    Object.assign(view, { getWebContentsId: () => 42, focus: () => order.push('guest-frame-focus') })
    document.body.append(view)
    Object.assign(contents, {
      id: 42,
      hostWebContents: { mainFrame: frame },
      paste: () => { order.push('paste'); paste() },
    })
    const captured = (await captureEditableContext(contents, frame, vi.fn()))!
    other.focus()
    await captured.run('paste')
    expect(order).toEqual(['guest-frame-focus', 'paste'])
    expect(contents.focus).not.toHaveBeenCalled()
    captured.close()
  })

  it('does not edit a different field after the original target is removed', async () => {
    const { target, other, frame, contents, paste } = source()
    const captured = (await captureEditableContext(contents, frame, vi.fn()))!
    target.remove()
    other.focus()
    await expect(captured.run('paste')).rejects.toThrow('target was removed')
    expect(paste).not.toHaveBeenCalled()
    captured.close()
  })
})
