// @vitest-environment jsdom
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { MessageFilePreviewPanel } from '../../../../apps/desktop/src/components/chat/MessageFilePreviewPanel'
import { HtmlPreviewSurface } from '../../../../apps/desktop/src/components/preview/HtmlPreviewSurface'
import { ImageRenderer } from '../../../../apps/desktop/src/session/renderer/lib/editor/image-renderer'
import { DocumentPreviewContent } from '../../../../apps/desktop/src/components/chat/DocumentPreviewContent'
import { runWindowMenuCommand, type WindowMenuCommandTarget } from '../../../../apps/desktop/electron/window-menu-commands'
import { bindAppPageZoom, createFileZoomView } from '../../../../apps/desktop/src/components/preview/file-content-zoom'
import { ZoomMenuRow } from '../../../../apps/desktop/src/components/preview/ZoomMenuRow'
import { platform } from '../../../../apps/desktop/src/platform'
import { readInterface, writeInterface } from '../../../../apps/desktop/src/lib/viewStateTable'
import { viewStateCache } from '../../../../apps/desktop/src/session/renderer/lib/stores/view-state-cache'
import { PREVIEW_RESTORED_MESSAGE_TYPE, PREVIEW_RESTORE_MESSAGE_TYPE, PREVIEW_SCROLL_MESSAGE_TYPE } from '../../../../apps/desktop/src/session/shared/preview/preview-link-script'
import { DOCUMENT_MAX_ZOOM, DOCUMENT_MIN_ZOOM, pinchZoom } from '../../../../apps/desktop/src/session/shared/preview/pinch-zoom'

let harness: ReturnType<typeof createReactHarness>
const originalVisibility = HTMLElement.prototype.checkVisibility
beforeEach(() => { harness = createReactHarness(); localStorage.clear(); viewStateCache.forget('view:'); HTMLElement.prototype.checkVisibility = () => true })
afterEach(() => { harness.cleanup(); localStorage.clear(); viewStateCache.forget('view:'); HTMLElement.prototype.checkVisibility = originalVisibility })
const preview = (kind: 'markdown' | 'text') => createElement(MessageFilePreviewPanel, {
  kind, content: 'A readable file', file: { fileName: kind === 'text' ? 'notes.txt' : 'README.md', sizeBytes: 15, mimeType: 'text/plain' }, loading: false, onClose() {},
})
const native = () => {
  let level = 0
  const contents = { executeJavaScript: vi.fn(async (source: string) => Function('document', 'CustomEvent', `return ${source}`)(document, CustomEvent)), getZoomLevel: () => level, setZoomLevel: vi.fn((value: number) => { level = value }) }
  return { contents, target: { contents, window: {} } as unknown as WindowMenuCommandTarget }
}

it('zooms the actual workspace image using its fitted geometry; the next image opens whole', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  const draw = async (path: string) => {
    await harness.render(createElement(ImageRenderer, { file: { path, content: `data:image/png,${path}` } }))
    const image = harness.container.querySelector('img')!
    Object.defineProperties(image, { naturalWidth: { configurable: true, value: 2000 }, naturalHeight: { configurable: true, value: 1000 } })
    await act(async () => image.dispatchEvent(new Event('load')))
    return image
  }
  const image = await draw('first.png')
  const viewport = harness.container.firstElementChild as HTMLElement
  viewport.tabIndex = -1; viewport.focus()
  const before = parseFloat(image.style.width)
  const n = native()
  await act(async () => runWindowMenuCommand('zoomIn', n.target))
  expect(parseFloat(image.style.width)).toBeGreaterThan(before)
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
  expect(parseFloat((await draw('second.png')).style.width)).toBeCloseTo(before)
})

it('a platform without reading zoom memory (the phone) zooms an image preview on double tap, opens the next one whole and stores nothing', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  platform.capabilities.readingZoomMemory = false
  onTestFinished(() => { platform.capabilities.readingZoomMemory = true })
  writeInterface('gugu.file-content-zoom.image', 2)
  const draw = async (path: string) => {
    await harness.render(createElement(ImageRenderer, { file: { path, content: `data:image/png,${path}` } }))
    const image = harness.container.querySelector('img')!
    Object.defineProperties(image, { naturalWidth: { configurable: true, value: 2000 }, naturalHeight: { configurable: true, value: 1000 } })
    await act(async () => image.dispatchEvent(new Event('load')))
    return image
  }
  const image = await draw('first.png')
  const whole = parseFloat(image.style.width)
  expect(whole).toBeCloseTo(2000 * (1000 - 32) / 2000)
  const viewport = harness.container.firstElementChild as HTMLElement
  await act(async () => viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 100 })))
  expect(parseFloat(image.style.width)).toBeGreaterThan(whole)
  expect(readInterface('gugu.file-content-zoom.image')).toBe(2)
  await harness.render(createElement('div'))
  expect(parseFloat((await draw('second.png')).style.width)).toBeCloseTo(whole)
})

// Installed only under apps/desktop: the bare name does not resolve from tests/, so a mock under it misses the product import.
const PDFJS = '../../../../apps/desktop/node_modules/pdfjs-dist/legacy/build/pdf.mjs'

it('zooms PDF from keys with no lasting control (zoom B): the ratio floats up over the view and the toolbar stays unscaled', async () => {
  // Rendering is deliberately pending: zoom ownership must already work before the PDF library answers.
  vi.doMock(PDFJS, () => ({ GlobalWorkerOptions: {}, getDocument: () => ({ promise: new Promise(() => {}), destroy() {} }) }))
  await harness.render(createElement(DocumentPreviewContent, { kind: 'pdf', content: new ArrayBuffer(0), title: 'report.pdf' }))
  const viewport = harness.container.querySelector<HTMLElement>('.document-preview-pdf-viewport')!
  viewport.tabIndex = -1; viewport.focus()
  const n = native()
  await act(async () => runWindowMenuCommand('zoomIn', n.target))
  expect(document.body.querySelector('[role="status"]')!.textContent).toBe('120%')
  expect(harness.container.querySelector('.document-preview-toolbar')!.textContent).not.toContain('%')
  expect((harness.container.querySelector('.document-preview-toolbar') as HTMLElement).style.zoom).toBe('')
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
  vi.doUnmock(PDFJS)
})

it.each(['markdown', 'text'] as const)('native zoom changes %s content while the host window stays at its original scale; reset and reopen retain the type preference', async kind => {
  await harness.render(preview(kind))
  const viewport = harness.container.querySelector<HTMLElement>('[data-file-selection]')!
  viewport.tabIndex = -1
  viewport.focus()
  const n = native()
  await act(async () => runWindowMenuCommand('zoomIn', n.target))
  expect(Number((viewport.firstElementChild as HTMLElement).style.zoom)).toBeCloseTo(1.2)
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
  await harness.render(createElement('div'))
  await harness.render(preview(kind))
  const reopened = harness.container.querySelector<HTMLElement>('[data-file-selection]')!
  expect(Number((reopened.firstElementChild as HTMLElement).style.zoom)).toBeCloseTo(1.2)
  reopened.tabIndex = -1
  reopened.focus()
  await act(async () => runWindowMenuCommand('resetZoom', n.target))
  expect(Number((reopened.firstElementChild as HTMLElement).style.zoom)).toBe(1)
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
})

it('keeps markdown and code/text separate and leaves keys outside a file on the original window route', async () => {
  await harness.render(preview('markdown'))
  const viewport = harness.container.querySelector<HTMLElement>('[data-file-selection]')!
  viewport.tabIndex = -1; viewport.focus()
  await act(async () => viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })))
  expect(Number((viewport.firstElementChild as HTMLElement).style.zoom)).toBeCloseTo(1.2)
  await harness.render(preview('text'))
  expect(Number((harness.container.querySelector('[data-file-selection]')!.firstElementChild as HTMLElement).style.zoom)).toBe(1)
  await harness.render(createElement('input'))
  harness.container.querySelector('input')!.focus()
  const n = native()
  await runWindowMenuCommand('zoomIn', n.target)
  expect(n.contents.setZoomLevel).toHaveBeenCalledWith(0.5)
})

it('binds HTML zoom to the displayed iframe and refuses unrelated and hidden sources', async () => {
  await harness.render(createElement(HtmlPreviewSurface, { fileName: 'page.html', url: 'blob:current', onLink: () => true }))
  const frame = harness.container.querySelector('iframe')!
  const change = (source: MessageEventSource | null) => window.dispatchEvent(new MessageEvent('message', { source, data: { type: 'gugu-preview-zoom', command: 'zoomIn' } }))
  await act(async () => { change(window); change(null) })
  expect(readInterface('gugu.file-content-zoom.html')).toBeUndefined()
  await act(async () => change(frame.contentWindow))
  expect(readInterface<number>('gugu.file-content-zoom.html')).toBeCloseTo(1.2)
  await harness.render(createElement(HtmlPreviewSurface, { fileName: 'page.html', url: 'blob:next', onLink: () => true }))
  const next = harness.container.querySelectorAll('iframe')[1]!
  // Loading is not permission to update the visible old document's preference.
  await act(async () => change(next.contentWindow))
  expect(readInterface<number>('gugu.file-content-zoom.html')).toBeCloseTo(1.2)
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
})

it.each([false, true])('keeps the old HTML preview visible until its replacement restores, with anchor=%s', async withAnchor => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  const scroll = { x: 3, y: 5 }
  const props = { fileName: 'page.html', onLink: () => true, scrollPosition: scroll }
  const emit = (frame: HTMLIFrameElement, data: object) =>
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data }))

  await harness.render(createElement(HtmlPreviewSurface, { ...props, url: 'blob:current' }))
  const previous = harness.container.querySelector('iframe')!
  await act(async () => emit(previous, { type: PREVIEW_SCROLL_MESSAGE_TYPE, x: 12, y: 34 }))
  expect(scroll).toEqual({ x: 12, y: 34 })

  const anchor = withAnchor ? { id: 'section-2' } : undefined
  await harness.render(createElement(HtmlPreviewSurface, { ...props, url: 'blob:next', anchor }))
  const next = harness.container.querySelectorAll('iframe')[1]!
  const post = vi.spyOn(next.contentWindow!, 'postMessage')
  await act(async () => next.dispatchEvent(new Event('load')))
  expect(post).toHaveBeenCalledWith({ type: PREVIEW_RESTORE_MESSAGE_TYPE, ...(anchor ? { anchor: anchor.id } : scroll) }, '*')
  expect(previous.classList.contains('visible')).toBe(true)
  expect(next.classList.contains('invisible')).toBe(true)

  await act(async () => emit(next, { type: PREVIEW_RESTORED_MESSAGE_TYPE }))
  expect(harness.container.querySelectorAll('iframe')).toHaveLength(1)
  expect(harness.container.querySelector('iframe')).toBe(next)
  expect(next.classList.contains('visible')).toBe(true)
})

it('zooms a Word document from keys like every readable view, remembered for Word documents', async () => {
  vi.doMock('docx-preview', () => ({ renderAsync: () => new Promise(() => {}) }))
  await harness.render(createElement(DocumentPreviewContent, { kind: 'docx', content: new ArrayBuffer(0), title: 'doc.docx' }))
  const root = harness.container.querySelector<HTMLElement>('[data-testid="docx-preview"]')!
  root.tabIndex = -1; root.focus()
  const n = native()
  await act(async () => runWindowMenuCommand('zoomIn', n.target))
  expect(Number(harness.container.querySelector<HTMLElement>('.document-preview-docx-body')!.style.zoom)).toBeCloseTo(1.2)
  expect(readInterface<number>('gugu.file-content-zoom.docx')).toBeCloseTo(1.2)
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
  vi.doUnmock('docx-preview')
})

it('zooms an App page as a whole from the window keys while it has focus, remembered per App; the window stays at its scale', async () => {
  const box = document.createElement('div')
  const page = Object.assign(document.createElement('div'), { tabIndex: 0, setZoomFactor: vi.fn() })
  box.append(page); document.body.append(box)
  const off = bindAppPageZoom(box, page, 'office')
  page.dispatchEvent(new Event('dom-ready'))
  expect(page.setZoomFactor).toHaveBeenLastCalledWith(1)
  page.focus()
  const n = native()
  await act(async () => runWindowMenuCommand('zoomIn', n.target))
  expect(page.setZoomFactor).toHaveBeenLastCalledWith(1.2)
  expect(readInterface<number>('gugu.file-content-zoom.app:office')).toBeCloseTo(1.2)
  expect(n.contents.setZoomLevel).not.toHaveBeenCalled()
  // Another App keeps its own size; a page loaded anew is zoomed again.
  expect(readInterface('gugu.file-content-zoom.app:kanban')).toBeUndefined()
  page.setZoomFactor.mockClear()
  page.dispatchEvent(new Event('dom-ready'))
  expect(page.setZoomFactor).toHaveBeenLastCalledWith(1.2)
  off(); box.remove()
})

it('an App page\'s pinch and ⌘/Ctrl+= come from its preload: the pinch at the file previews\' rate, the key one zoom-in step; the same remembered size', () => {
  const box = document.createElement('div')
  const page = Object.assign(document.createElement('div'), { tabIndex: 0, setZoomFactor: vi.fn() })
  box.append(page); document.body.append(box)
  const off = bindAppPageZoom(box, page, 'sheets')
  const sent = (channel: string, ...args: unknown[]) => page.dispatchEvent(Object.assign(new Event('ipc-message'), { channel, args }))
  sent('gugu-page-pinch', -20)
  expect(readInterface<number>('gugu.file-content-zoom.app:sheets')).toBeCloseTo(pinchZoom(1, -20, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM))
  sent('gugu-page-zoom', 'resetZoom')
  sent('gugu-page-zoom', 'zoomIn')
  expect(readInterface<number>('gugu.file-content-zoom.app:sheets')).toBeCloseTo(1.2)
  expect(page.setZoomFactor).toHaveBeenLastCalledWith(1.2)
  // A mouse wheel's notch is one step at most, as in a preview; the range holds.
  for (let i = 0; i < 40; i++) sent('gugu-page-pinch', 120)
  expect(readInterface<number>('gugu.file-content-zoom.app:sheets')).toBeCloseTo(DOCUMENT_MIN_ZOOM)
  // What is not a zoom is not taken as one; after off, nothing is heard.
  sent('gugu-page-zoom', 'reload'); sent('gugu-page-pinch', 'x'); sent('gugu-page-painted')
  expect(readInterface<number>('gugu.file-content-zoom.app:sheets')).toBeCloseTo(DOCUMENT_MIN_ZOOM)
  off()
  sent('gugu-page-zoom', 'resetZoom')
  expect(readInterface<number>('gugu.file-content-zoom.app:sheets')).toBeCloseTo(DOCUMENT_MIN_ZOOM)
  box.remove()
})

it('the ⋯ menu row steps the zoom of its view like the keys, remembers it for the next view, and resets it from its ratio', async () => {
  const view = createFileZoomView()
  await harness.render(createElement(ZoomMenuRow, { kind: 'markdown', view }))
  const [out, ratio, into] = Array.from(harness.container.querySelectorAll('button'))
  expect(ratio!.textContent).toBe('100%')
  await act(async () => into!.click())
  expect(ratio!.textContent).toBe('120%')
  expect(view.get('markdown')).toBeCloseTo(1.2)
  expect(readInterface<number>('gugu.file-content-zoom.markdown')).toBeCloseTo(1.2)
  await act(async () => out!.click())
  expect(readInterface<number>('gugu.file-content-zoom.markdown')).toBeCloseTo(1)
  await act(async () => { into!.click(); ratio!.click() })
  expect(ratio!.textContent).toBe('100%')
})

// #2567: two files of one kind open side by side (a split) — zooming one left the other following it.
it('zooming one of two previews of a kind leaves the other at its ratio; a preview opened next starts from the last one', async () => {
  const zoomOf = (panel: Element) => Number(((panel.querySelector('[data-file-selection]')!.firstElementChild) as HTMLElement).style.zoom)
  const split = (third: boolean) => createElement('div', null, preview('markdown'), preview('markdown'), third ? preview('markdown') : null)
  await harness.render(split(false))
  const [left, right] = Array.from(harness.container.querySelectorAll('[data-testid="message-file-preview-panel"]'))
  const viewport = right!.querySelector<HTMLElement>('[data-file-selection]')!
  viewport.tabIndex = -1; viewport.focus()
  await act(async () => viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '-', metaKey: true, bubbles: true, cancelable: true })))
  expect(zoomOf(right!)).toBeCloseTo(1 / 1.2)
  expect(zoomOf(left!)).toBe(1)
  await harness.render(split(true))
  const panels = Array.from(harness.container.querySelectorAll('[data-testid="message-file-preview-panel"]'))
  expect(panels.map(zoomOf).map((zoom) => Number(zoom.toFixed(3)))).toEqual([1, Number((1 / 1.2).toFixed(3)), Number((1 / 1.2).toFixed(3))])
})

it('zooming one of two HTML pages side by side sends the new ratio to that page only', async () => {
  await harness.render(createElement('div', null,
    createElement(HtmlPreviewSurface, { fileName: 'left.html', url: 'blob:left', onLink: () => true }),
    createElement(HtmlPreviewSurface, { fileName: 'right.html', url: 'blob:right', onLink: () => true })))
  const [left, right] = Array.from(harness.container.querySelectorAll('iframe'))
  const sent = (frame: HTMLIFrameElement) => vi.spyOn(frame.contentWindow!, 'postMessage')
  const toLeft = sent(left!)
  const toRight = sent(right!)
  await act(async () => window.dispatchEvent(new MessageEvent('message', { source: right!.contentWindow, data: { type: 'gugu-preview-zoom', command: 'zoomOut' } })))
  const zooms = (spy: typeof toLeft) => spy.mock.calls.map(([data]) => data as { type?: string; zoom?: number }).filter((data) => data.type === 'gugu-preview-set-zoom').map((data) => Number(data.zoom!.toFixed(3)))
  expect(zooms(toRight)).toEqual([Number((1 / 1.2).toFixed(3))])
  expect(zooms(toLeft)).toEqual([])
})
