import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { detectPlatform } from '@tanstack/react-hotkeys'
import { expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { AUTOMATION_TEST_IDS as ids } from '@/lib/automationDom'
import { openImageViewer } from '@/lib/imageViewer'
import { platform } from '@/platform'
import { until } from '../../../../../../../tests/support/awaitCondition'

const key = detectPlatform() === 'mac' ? 'Meta' : 'Control'
const copy = () => userEvent.keyboard(`{${key}>}c{/${key}}`)

// Exercise repeated trusted editing commands in Chromium, not the macOS menu.
async function repeatCopy() {
  const session = cdp()
  const stroke = { key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: key === 'Meta' ? 4 : 2 }
  await session.send('Input.dispatchKeyEvent', { ...stroke, type: 'rawKeyDown', commands: ['Copy'], autoRepeat: true })
  await session.send('Input.dispatchKeyEvent', { ...stroke, type: 'keyUp', modifiers: 0 })
}

type CopyEvent = { trusted: boolean; claimed: boolean; text: string; viewer: boolean }

async function fixture(ownWindow: boolean) {
  await page.viewport(1280, 800)
  // Match a supported browser accessibility setting. PhotoSwipe cannot tear down the normal overlay
  // until the opening transition ends; here we exercise copy routing, not transitions.
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true)
  const host = document.body.appendChild(document.createElement('div'))
  const frame = ownWindow ? document.body.appendChild(document.createElement('iframe')) : undefined
  if (frame) frame.style.cssText = 'display:block;width:100%;height:700px'
  const doc = frame?.contentDocument ?? document
  const root = createRoot(host)
  const write = vi.spyOn(platform, 'writeClipboardImage').mockResolvedValue(undefined)
  const copies: CopyEvent[] = []
  const captureWithoutSystemClipboard = (event: Event) => {
    const copyDoc = (event.currentTarget as Window).document
    const active = copyDoc.activeElement
    const field = active?.matches('input,textarea') ? active as HTMLInputElement | HTMLTextAreaElement : null
    const text = field ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : copyDoc.getSelection()?.toString() ?? ''
    copies.push({ trusted: event.isTrusted, claimed: event.defaultPrevented, text, viewer: copyDoc === doc })
    // Window bubble runs after the product's document listener. Observe whether the product claimed the
    // native event, then prevent its default system write in this fixture only.
    event.preventDefault()
  }
  const windows = new Set([window, doc.defaultView!])
  for (const win of windows) win.addEventListener('copy', captureWithoutSystemClipboard)
  const releaseFixture = () => {
    for (const win of windows) win.removeEventListener('copy', captureWithoutSystemClipboard)
    write.mockRestore()
    vi.unstubAllGlobals()
  }
  if (frame) vi.stubGlobal('__GUGU_SESSIONPAGE_VIEW_REQUESTS__', {
    openChat: vi.fn(),
    openImageWindow: async () => ({ win: frame.contentWindow, drawn() {}, close: async () => {} }),
  })
  const rasters = await Promise.all([8, 12].map(async (width) => {
    const canvas = new OffscreenCanvas(width, 6)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = width === 8 ? 'red' : 'blue'
    ctx.fillRect(0, 0, width, 6)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return { blob, url: URL.createObjectURL(blob), size: { width, height: 6 } }
  }))
  try {
    await act(async () => root.render(<ImagePreviewProvider><img alt="origin" src={rasters[0].url} /></ImagePreviewProvider>))
    await until('viewer host mounted', () => !!host.querySelector('img'))
    openImageViewer(rasters.map(({ url, size }, index) => ({ url, size, alt: String(index) })), 0)
    const find = (id: string) => doc.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
    await until('image viewer ready', () => !!find(ids.imagePreviewCopy))
    const overlay = find(ids.imagePreviewOverlay)
    const focusViewer = () => {
      const button = find(ids.imagePreviewClose)
      button.focus()
      if (frame) expect(document.activeElement).toBe(frame)
      expect(doc.activeElement).toBe(button)
      expect(doc.hasFocus()).toBe(true)
    }
    const close = async () => {
      try {
        root.unmount()
        await until('the viewer relinquishes focus before teardown', () => !overlay.isConnected)
      } finally {
        frame?.remove()
        host.remove()
        rasters.forEach(({ url }) => URL.revokeObjectURL(url))
        releaseFixture()
        await cdp().send('Emulation.setEmulatedMedia', { features: [] })
      }
    }
    return { doc, overlay, find, close, focusViewer, write, rasters, copies }
  } catch (error) {
    root.unmount()
    frame?.remove()
    host.remove()
    rasters.forEach(({ url }) => URL.revokeObjectURL(url))
    releaseFixture()
    await cdp().send('Emulation.setEmulatedMedia', { features: [] })
    throw error
  }
}

it('the standalone copy shortcut copies the current image before and after switching slides', async () => {
  const view = await fixture(true)
  try {
    view.focusViewer()
    await copy()
    await until('shortcut copies the first slide', () => view.write.mock.calls.length === 1)
    view.find(ids.imagePreviewNext).click()
    await until('the second slide is shown', () => view.find(ids.imagePreviewImage)?.getAttribute('alt') === '1')
    view.focusViewer()
    await copy()
    await until('shortcut copies the second slide', () => view.write.mock.calls.length === 2)
    const blobs = view.write.mock.calls.map(([blob]) => blob)
    const bytes = (blob: Blob) => blob.arrayBuffer()
    expect(blobs.map(blob => blob.type)).toEqual(['image/png', 'image/png'])
    expect(await Promise.all(blobs.map(bytes))).toEqual(await Promise.all(view.rasters.map(({ blob }) => bytes(blob))))
  } finally { await view.close() }
})

it('leaves selected text and focused inputs with their normal copy behavior', async () => {
  const view = await fixture(true)
  try {
    const title = view.overlay.appendChild(view.doc.createElement('span'))
    title.style.userSelect = 'text'
    title.textContent = 'This is the selected fixture label.'
    view.focusViewer()
    view.doc.getSelection()!.selectAllChildren(title)
    await copy()
    expect(view.copies.at(-1)).toEqual({ trusted: true, claimed: false, text: title.textContent, viewer: true })
    view.doc.getSelection()!.removeAllRanges()

    const field = view.overlay.appendChild(view.doc.createElement('input'))
    field.value = 'Synthetic composing field'
    field.focus()
    field.select()
    await copy()
    expect(view.copies.at(-1)).toEqual({ trusted: true, claimed: false, text: field.value, viewer: true })
    field.setSelectionRange(0, 0)
    await copy()
    expect(view.write).not.toHaveBeenCalled()
  } finally { await view.close() }
})

it('does not intercept copy from the in-page image overlay', async () => {
  const view = await fixture(false)
  try {
    view.focusViewer()
    await copy()
    expect(view.write).not.toHaveBeenCalled()
  } finally { await view.close() }
})

it('writes once while the standalone viewer receives repeated copy shortcuts', async () => {
  const view = await fixture(true)
  let release!: () => void
  try {
    const pending = new Promise<void>(resolve => { release = resolve })
    view.write.mockImplementationOnce(() => pending)
    view.focusViewer()
    await copy()
    await until('there is one clipboard write in flight', () => view.write.mock.calls.length === 1)
    const start = view.copies.length
    for (let repeats = 0; repeats < 3; repeats++) await repeatCopy()
    expect(view.copies.slice(start).map(({ trusted, viewer }) => [trusted, viewer])).toEqual([[true, true], [true, true], [true, true]])
    expect(view.write).toHaveBeenCalledTimes(1)
    await act(async () => { release(); await pending })
  } finally { release?.(); await view.close() }
})
