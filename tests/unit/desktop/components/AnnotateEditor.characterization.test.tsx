// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AnnotateEditor from '@/components/imageAnnotate/AnnotateEditor'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const paint = vi.hoisted(() => ({
  image: vi.fn<typeof import('@/components/imageAnnotate/annotateRender').loadAnnotationImage>(),
  raster: vi.fn<typeof import('@/components/imageAnnotate/annotateRender').renderBackground>(),
  vectors: vi.fn<typeof import('@/components/imageAnnotate/annotateRender').renderVectors>(),
}))
vi.mock('@/components/imageAnnotate/annotateRender', async original => ({
  ...await original<typeof import('@/components/imageAnnotate/annotateRender')>(),
  loadAnnotationImage: paint.image, renderBackground: paint.raster, renderVectors: paint.vectors,
}))

let harness: ReturnType<typeof createReactHarness>
const item = { url: 'blob:example', alt: 'Example image' }

beforeEach(() => {
  vi.resetAllMocks()
  const image = new Image()
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  paint.image.mockResolvedValue(image)
  vi.stubGlobal('ResizeObserver', class {
    observe(element: HTMLElement) {
      Object.defineProperties(element, { clientWidth: { value: 432 }, clientHeight: { value: 332 } })
    }
    disconnect() {}
  })
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); vi.unstubAllGlobals() })

it('anchors the text editor to the shape and redraws vectors without rebuilding the bitmap', async () => {
  await renderWithAppProviders(harness, <AnnotateEditor item={item} mobile={false} onCancel={() => {}} onDone={() => {}} />)
  const stage = harness.container.querySelector<HTMLDivElement>('.ia-stage')!
  const plane = stage.querySelector<HTMLDivElement>('.ia-plane')!
  Object.assign(stage, { setPointerCapture: vi.fn(), hasPointerCapture: () => false, releasePointerCapture: vi.fn() })
  expect(paint.raster).toHaveBeenCalledOnce()
  expect(stage.querySelector('textarea')).toBeNull()

  const textTool = harness.container.querySelector<HTMLButtonElement>('button[aria-label="文字"]')!
  await act(async () => textTool.click())
  for (const type of ['pointerdown', 'pointerup']) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 100, clientY: 60 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    await act(async () => stage.dispatchEvent(event))
  }

  expect(stage.querySelector('textarea')).toBe(document.activeElement)
  expect(plane.style.getPropertyValue('--ia-text-x')).toBe('100px')
  expect(plane.style.getPropertyValue('--ia-text-y')).toBe('60px')
  expect(plane.style.getPropertyValue('--ia-text-width')).toBe('160px')
  expect(paint.vectors.mock.lastCall?.[1].shapes).toMatchObject([{ kind: 'text', at: { x: 100, y: 60 } }])
  expect(paint.raster).toHaveBeenCalledOnce()
})

it('shows a background render error while leaving the editor cancellable on the phone', async () => {
  paint.raster.mockImplementationOnce(() => { throw new Error('Original pixels could not be drawn') })
  const onCancel = vi.fn()
  await renderWithAppProviders(harness, <AnnotateEditor item={item} mobile onCancel={onCancel} onDone={() => {}} />)

  expect(harness.container.querySelector('[role="alert"]')?.textContent).toBe('Original pixels could not be drawn')
  const cancel = [...harness.container.querySelectorAll('button')].find(button => button.textContent === '取消')!
  await act(async () => cancel.click())
  expect(onCancel).toHaveBeenCalledOnce()
})
