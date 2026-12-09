import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { detectPlatform } from '@tanstack/react-hotkeys'
import { expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { useTranslation } from 'react-i18next'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { AUTOMATION_TEST_IDS as ids } from '@/lib/automationDom'
import { openImageViewer } from '@/lib/imageViewer'
import { platform } from '@/platform'
import { until } from '../../../../../../../tests/support/awaitCondition'

const key = detectPlatform() === 'mac' ? 'Meta' : 'Control'
const copy = () => userEvent.keyboard(`{${key}>}c{/${key}}`)

// On Linux the normal hotkey above exercises Ctrl+C. A trusted editor command carries the Command
// modifier through Chromium too, without claiming that this is the macOS Electron Edit menu.
async function commandCopy(modifier: 'Command' | 'Control', autoRepeat = false) {
  const session = cdp()
  const key = { key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: modifier === 'Command' ? 4 : 2 }
  await session.send('Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown', commands: ['Copy'], autoRepeat })
  await session.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp', modifiers: 0 })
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
  const labels = { more: '', copy: '' }
  function ImageFixture() {
    const { t } = useTranslation('main')
    labels.more = t('shell.imagePreview.more')
    labels.copy = t('shell.imagePreview.copy')
    return <ImagePreviewProvider><img alt="origin" src={rasters[0].url} /></ImagePreviewProvider>
  }
  try {
    await act(async () => root.render(<ImageFixture />))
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
    return { doc, overlay, find, close, focusViewer, write, rasters, copies, labels }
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

it('the standalone copy shortcut and toolbar use the same PNG action on the current slide', async () => {
  const view = await fixture(true)
  try {
    view.focusViewer()
    await copy()
    await expect.poll(() => view.write.mock.calls.length, { timeout: 2_000 }).toBe(1)

    // The native Edit menu asks whether Copy is enabled before sending the editing command when nothing is selected.
    expect(view.doc.queryCommandEnabled('copy')).toBe(true)
    view.find(ids.imagePreviewNext).click()
    await until('the second slide is shown', () => view.find(ids.imagePreviewImage)?.getAttribute('alt') === '1')
    view.focusViewer()
    // Chromium's editing command takes the same clipboard route as the operating system's Edit > Copy.
    expect(view.doc.execCommand('copy')).toBe(true)
    await until('native editing command copies the new slide', () => view.write.mock.calls.length === 2)

    view.find(ids.imagePreviewCopy).click()
    await until('toolbar copies the new slide as well', () => view.write.mock.calls.length === 3)
    const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())
    expect(view.write.mock.calls.map(([blob]) => blob.type)).toEqual(['image/png', 'image/png', 'image/png'])
    const captured = await Promise.all(view.write.mock.calls.map(([blob]) => bytes(blob)))
    const [first, second] = await Promise.all(view.rasters.map(({ blob }) => bytes(blob)))
    expect(captured).toEqual([first, second, second])
  } finally { await view.close() }
})

it('does not turn selecting text, typing, other modifiers or another document into image copy', async () => {
  const view = await fixture(true)
  try {
    // CSS normally makes most photo chrome unselectable. These fixture controls exercise real native text selection.
    const title = view.overlay.appendChild(view.doc.createElement('span'))
    title.style.userSelect = 'text'
    title.textContent = 'This is the selected fixture label.'
    view.focusViewer()
    view.doc.getSelection()!.selectAllChildren(title)
    await copy()
    expect(view.copies.at(-1)).toEqual({ trusted: true, claimed: false, text: title.textContent, viewer: true })
    expect(view.write).not.toHaveBeenCalled()
    view.doc.getSelection()!.removeAllRanges()

    const field = view.overlay.appendChild(view.doc.createElement('input'))
    field.value = 'Synthetic composing field'
    field.focus()
    field.select()
    await copy()
    expect(view.copies.at(-1)).toEqual({ trusted: true, claimed: false, text: field.value, viewer: true })
    expect(view.write).not.toHaveBeenCalled()
    field.setSelectionRange(0, 0)
    await copy()
    expect(view.write).not.toHaveBeenCalled()

    view.focusViewer()
    await userEvent.keyboard(`{${key}>}{Shift>}c{/Shift}{/${key}}`)
    await userEvent.keyboard(`{${key}>}{Alt>}c{/Alt}{/${key}}`)
    expect(view.write).not.toHaveBeenCalled()

    // The same hotkey in the opener is not routed to its image window.
    const opener = document.body.appendChild(document.createElement('button'))
    try {
      opener.focus()
      await copy()
      expect(view.write).not.toHaveBeenCalled()
    } finally { opener.remove() }
  } finally { await view.close() }
})

it('does not claim the copy shortcut from the in-page overlay', async () => {
  const view = await fixture(false)
  try {
    view.focusViewer()
    await copy()
    expect(view.write).not.toHaveBeenCalled()
  } finally { await view.close() }
})

it('leaves the existing toolbar copy available without a keyboard or native menu command', async () => {
  const view = await fixture(true)
  try {
    view.find(ids.imagePreviewCopy).click()
    await until('the existing toolbar forwards one PNG', () => view.write.mock.calls.length === 1)
    expect(await view.write.mock.calls[0][0].arrayBuffer()).toEqual(await view.rasters[0].blob.arrayBuffer())
  } finally { await view.close() }
})

it.each(['Control', 'Command'] as const)('accepts a trusted Copy editing command carried by %s, but not a synthetic event', async (modifier) => {
  const view = await fixture(true)
  try {
    const { ClipboardEvent } = view.doc.defaultView as Window & typeof globalThis
    view.focusViewer()
    view.overlay.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true }))
    expect(view.copies.at(-1)?.trusted).toBe(false)
    expect(view.write).not.toHaveBeenCalled()
    await commandCopy(modifier)
    await expect.poll(() => view.write.mock.calls.length, { timeout: 2_000 }).toBe(1)
    expect(view.copies.at(-1)?.trusted).toBe(true)
  } finally { await view.close() }
})

it('keeps only one image write in flight for trusted repeated copy in the same viewer', async () => {
  const view = await fixture(true)
  let release!: () => void
  try {
    const pending = new Promise<void>(resolve => { release = resolve })
    view.write.mockImplementationOnce(() => pending)
    view.find(ids.imagePreviewCopy).click()
    await expect.poll(() => view.write.mock.calls.length, { timeout: 2_000 }).toBe(1)
    view.focusViewer()
    const modifier = key === 'Meta' ? 'Command' : 'Control'
    const start = view.copies.length
    for (let times = 0; times < 3; times++) await commandCopy(modifier, true)
    expect(view.copies.slice(start).map(({ trusted, viewer }) => [trusted, viewer])).toEqual([[true, true], [true, true], [true, true]])
    expect(view.write).toHaveBeenCalledTimes(1)
    await act(async () => { release(); await pending })
  } finally { release?.(); await view.close() }
})

it('copies again after the bridge finishes and the same viewer receives focus and a new shortcut', async () => {
  const view = await fixture(true)
  let release!: () => void
  try {
    const pending = new Promise<void>(resolve => { release = resolve })
    view.write.mockImplementationOnce(() => pending)
    view.find(ids.imagePreviewCopy).click()
    await expect.poll(() => view.write.mock.calls.length, { timeout: 2_000 }).toBe(1)
    await act(async () => { release(); await pending })
    await expect.poll(() => Boolean(view.overlay.querySelector('output')?.textContent), { timeout: 2_000 }).toBe(true)
    view.focusViewer()
    const start = view.copies.length
    await copy()
    expect(view.copies.slice(start).map(({ trusted, viewer }) => [trusted, viewer])).toEqual([[true, true]])
    await expect.poll(() => view.write.mock.calls.length, { timeout: 2_000 }).toBe(2)
    expect(await view.write.mock.calls[1][0].arrayBuffer()).toEqual(await view.rasters[0].blob.arrayBuffer())
  } finally { release?.(); await view.close() }
})

it('preserves Copy image in the standalone viewer More menu', async () => {
  const view = await fixture(true)
  try {
    const more = [...view.overlay.querySelectorAll<HTMLButtonElement>('button')].find(button => button.ariaLabel === view.labels.more)!
    await act(async () => more.click())
    const item = () => [...view.overlay.querySelectorAll<HTMLElement>('[role=menuitem]')].find(candidate => candidate.textContent?.trim() === view.labels.copy)
    await until('the existing More menu opens with Copy image', () => !!item())
    await act(async () => item()!.click())
    await until('the More menu uses the same PNG bridge', () => view.write.mock.calls.length === 1)
    expect(await view.write.mock.calls[0][0].arrayBuffer()).toEqual(await view.rasters[0].blob.arrayBuffer())
  } finally { await view.close() }
})
