import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { openImageViewer } from '@/lib/imageViewer'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'

async function annotated(run: (canvas: HTMLCanvasElement) => Promise<void>) {
  await page.viewport(1440, 900)
  await cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const image = new OffscreenCanvas(600, 360)
  image.getContext('2d')!.fillRect(0, 0, 600, 360)
  const url = URL.createObjectURL(await image.convertToBlob())
  try {
    flushSync(() => root.render(<ImagePreviewProvider><img alt="source" src={url} /></ImagePreviewProvider>))
    openImageViewer([{ url, size: { width: 600, height: 360 }, alt: 'source' }], 0)
    await page.getByTestId('image-preview-edit').click()
    const canvas = () => document.querySelector<HTMLCanvasElement>('.ia-plane canvas[aria-label]')!
    // The file's first test loads the editor for the first time, which took longer than the default second on CI.
    await vi.waitFor(() => expect(canvas()?.getBoundingClientRect().width).toBeCloseTo(600, 0), { timeout: 10_000 })
    await run(canvas())
  } finally {
    root.unmount()
    host.remove()
    URL.revokeObjectURL(url)
    await cdp().send('Emulation.setEmulatedMedia', { features: [] })
  }
}
const tool = (key: string) => userEvent.click(document.querySelector<HTMLButtonElement>(`.ia-tools button[title$="(${key})"]`)!)
const drawn = (canvas: HTMLCanvasElement, x: number, y = 60) =>
  canvas.getContext('2d')!.getImageData(x, y, 1, 1).data[3] > 0
// A selected corner is painted outside the rounded stroke. Hover alone is not selection.
const handle = (canvas: HTMLCanvasElement, x: number) =>
  canvas.getContext('2d')!.getImageData(x - 4, 56, 1, 1).data[3] === 255
const press = (canvas: HTMLCanvasElement, x: number, y: number) => userEvent.click(canvas, { position: { x, y } })
async function draw(canvas: HTMLCanvasElement, x: number) {
  await userEvent.dragAndDrop(canvas, canvas, { sourcePosition: { x, y: 60 }, targetPosition: { x: x + 90, y: 180 } })
  expect(drawn(canvas, x + 45)).toBe(true)
}
const undo = () => userEvent.keyboard('{Control>}z{/Control}')

it.each(['Backspace', 'Delete'])('deletes the selected rectangle with %s after editing a marker and undoes once', key =>
  annotated(async canvas => {
    await draw(canvas, 60)
    await tool('N')
    await press(canvas, 420, 240)
    const note = document.querySelector<HTMLInputElement>('[data-marker-note]')!
    expect(document.activeElement).toBe(note)
    await userEvent.keyboard('abc{Backspace}')
    expect(note.value).toBe('ab')
    await press(canvas, 105, 60)
    await userEvent.keyboard('{' + key + '}')
    expect(note.isConnected).toBe(true)
    expect(note.value).toBe('ab')
    expect(drawn(canvas, 105)).toBe(false)
    await undo()
    expect(drawn(canvas, 105)).toBe(true)
  }))

it.each(['Backspace', 'Delete'])('deletes a freshly drawn rectangle with %s', key =>
  annotated(async canvas => {
    await draw(canvas, 60)
    expect.soft(document.activeElement).toBe(canvas.closest('.ia-editor'))
    await userEvent.keyboard('{' + key + '}')
    expect(drawn(canvas, 105)).toBe(false)
    await undo()
    expect(drawn(canvas, 105)).toBe(true)
  }))

it('leaves Backspace to the text editor then deletes only the clicked rectangle', () =>
  annotated(async canvas => {
    await draw(canvas, 60)
    await tool('T')
    await press(canvas, 280, 200)
    const field = document.querySelector<HTMLTextAreaElement>('.ia-text-editor textarea')!
    await userEvent.keyboard('abc{Backspace}')
    expect(field.value).toBe('ab')
    await press(canvas, 105, 60)
    await userEvent.keyboard('{Delete}')
    expect(drawn(canvas, 105)).toBe(false)
    const letters = canvas.getContext('2d')!.getImageData(280, 200, 60, 30)
    expect(letters.data.some(channel => channel !== 0)).toBe(true)
  }))

it('does not show selection handles for a hovered but unselected shape', () =>
  annotated(async canvas => {
    await draw(canvas, 60)
    await tool('R')
    await userEvent.hover(canvas, { position: { x: 105, y: 60 } })
    expect.soft(handle(canvas, 60)).toBe(false)
    await userEvent.keyboard('{Backspace}')
    expect(drawn(canvas, 105)).toBe(true)
  }))

it.each(['Meta', 'Control'] as const)('keeps the ordinary single selection when clicking with %s', modifier =>
  annotated(async canvas => {
    for (const x of [60, 230, 400]) await draw(canvas, x)
    const handles = () => [60, 230, 400].map(x => handle(canvas, x))
    for (let click = 0; click < 2; click += 1) {
      await userEvent.click(canvas, { position: { x: 275, y: 60 }, modifiers: [modifier] })
      expect.soft(handles()).toEqual([false, true, false])
    }
    const strokes = () => [105, 275, 445].map(x => drawn(canvas, x))
    await userEvent.keyboard(modifier === 'Meta' ? '{Backspace}' : '{Delete}')
    expect(strokes()).toEqual([true, false, true])
    await undo()
    expect(strokes()).toEqual([true, true, true])
  }))

it('returns keyboard control to the viewer when leaving the editor', () =>
  annotated(async canvas => {
    await draw(canvas, 60)
    await userEvent.keyboard('{Escape}')
    await expect.element(page.getByTestId('image-preview-edit')).toBeVisible()
    const viewer = document.querySelector<HTMLElement>('.pswp')!
    expect(document.activeElement).toBe(viewer)
    const width = () => viewer.querySelector('.pswp__zoom-wrap img')!.getBoundingClientRect().width
    const initial = width()
    expect(initial).toBeGreaterThan(0)
    await userEvent.keyboard('{Control>}={/Control}')
    await vi.waitFor(() => expect(width()).toBeGreaterThan(initial))
    await userEvent.keyboard('e')
    await vi.waitFor(() => expect(document.querySelector('.ia-plane canvas')).not.toBeNull())
  }))

it('does not claim a composing Backspace or a Delete with no selection', () =>
  annotated(async canvas => {
    await draw(canvas, 60)
    const editor = canvas.closest('.ia-editor')!
    const composing = new KeyboardEvent('keydown', { key: 'Backspace', isComposing: true, bubbles: true, cancelable: true })
    expect(editor.dispatchEvent(composing)).toBe(true)
    expect(drawn(canvas, 105)).toBe(true)
    await tool('R')
    expect(editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))).toBe(true)
    expect(drawn(canvas, 105)).toBe(true)
  }))
