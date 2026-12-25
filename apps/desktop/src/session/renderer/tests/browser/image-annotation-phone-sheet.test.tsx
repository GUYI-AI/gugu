import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { openImageViewer } from '@/lib/imageViewer'
import { Sheet } from '@/components/ui/Sheet'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'

async function onPhone(run: (canvas: HTMLCanvasElement) => Promise<void>) {
  await page.viewport(390, 844)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const image = new OffscreenCanvas(600, 360)
  image.getContext('2d')!.fillRect(0, 0, 600, 360)
  const url = URL.createObjectURL(await image.convertToBlob())
  try {
    flushSync(() => root.render(<ImagePreviewProvider><img alt="source" src={url} /></ImagePreviewProvider>))
    openImageViewer([{ url, size: { width: 600, height: 360 }, alt: 'source' }], 0)
    // The editor measures the viewer as it mounts: wait out the opening animation before entering it.
    await new Promise(resolve => setTimeout(resolve, 800))
    await page.getByTestId('image-preview-edit').click()
    const canvas = () => [...document.querySelectorAll<HTMLCanvasElement>('.ia-plane canvas')].at(-1)!
    await until('the editor has drawn', () => (canvas()?.getBoundingClientRect().width ?? 0) > 100)
    await run(canvas())
  } finally {
    root.unmount()
    host.remove()
    URL.revokeObjectURL(url)
    document.documentElement.style.removeProperty('--phone-keyboard-inset')
  }
}

const viewer = () => document.querySelector<HTMLElement>('.pswp.gg-image-viewer')!
/** The panel, once it has finished sliding up. */
async function settled(content: string) {
  const panel = () => document.querySelector<HTMLElement>(content)?.closest<HTMLElement>('[role="dialog"]')
  await vi.waitFor(() => expect(panel()).toBeTruthy())
  let last = -1
  await vi.waitFor(async () => {
    const top = panel()!.getBoundingClientRect().top
    await new Promise(resolve => setTimeout(resolve, 120))
    const still = top === last && panel()!.getBoundingClientRect().top === top
    last = top
    expect(still).toBe(true)
  }, { timeout: 5000 })
  return panel()!.getBoundingClientRect()
}

async function addMarker(canvas: HTMLCanvasElement) {
  await userEvent.click(document.querySelector<HTMLButtonElement>('.ia-tools button[title$="(N)"]')!)
  await userEvent.click(canvas, { position: { x: 60, y: 60 } })
}

/** Closes the open sheet and waits until it is gone, so the next one opens on a settled editor. */
async function dismiss(content: string) {
  await userEvent.keyboard('{Escape}')
  await until('the sheet has closed', () => !document.querySelector(content))
}

// One case: the page has one image viewer, and each sheet is opened on the same editor.
it('stands each editor sheet on the bottom edge or the keyboard without scrolling the viewer', () =>
  onPhone(async canvas => {
    await addMarker(canvas)
    const note = await settled('.ia-note-sheet')
    expect.soft(viewer().scrollTop).toBe(0)
    expect.soft(Math.round(note.bottom)).toBe(window.innerHeight)
    await dismiss('.ia-note-sheet')

    viewer().scrollTop = 0
    await userEvent.click([...document.querySelectorAll<HTMLButtonElement>('.ia-header button')].at(-1)!)
    const done = await settled('.ia-completion-sheet')
    expect.soft(viewer().scrollTop).toBe(0)
    expect.soft(Math.round(done.bottom)).toBe(window.innerHeight)
    await dismiss('.ia-completion-sheet')

    viewer().scrollTop = 0
    document.documentElement.style.setProperty('--phone-keyboard-inset', '300px')
    await addMarker(canvas)
    expect.soft(Math.round((await settled('.ia-note-sheet')).bottom)).toBe(window.innerHeight - 300)
  }))

it.each([['full-screen', true], ['85dvh', false]])('keeps the top of a %s sheet on screen above the keyboard', async (_name, fullScreenMobile) => {
  await page.viewport(390, 844)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  document.documentElement.style.setProperty('--phone-keyboard-inset', '336px')
  try {
    flushSync(() => root.render(
      <Sheet fullScreenMobile={fullScreenMobile} onClose={() => {}} ariaLabel="tall"><input className="tall-field" /></Sheet>))
    const panel = await settled('.tall-field')
    expect.soft(Math.round(panel.bottom)).toBe(window.innerHeight - 336)
    expect.soft(panel.top).toBeGreaterThanOrEqual(0)
  } finally {
    root.unmount()
    host.remove()
    document.documentElement.style.removeProperty('--phone-keyboard-inset')
  }
})
