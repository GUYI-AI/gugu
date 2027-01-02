// @vitest-environment jsdom
// #6607 查看器宿主:PhotoSwipe 挂上咕咕的工具栏、手机形态、下载/复制、安卓返回键与按键不外泄。
// 手势与开合过渡是 PhotoSwipe 的本职,产品面实测在 mac1(见 #6607);这里钉住咕咕自己加的那一层。
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type PhotoSwipe from 'photoswipe'
import { detectPlatform } from '@tanstack/react-hotkeys'
import { KeyboardDispatcher } from '../../../../apps/desktop/src/session/renderer/lib/commands/keyboard-dispatcher'
import { commandRegistry } from '../../../../apps/desktop/src/session/renderer/lib/commands/registry'
import { ImagePreviewProvider } from '../../../../apps/desktop/src/components/ImagePreviewProvider'
import { downloadNameFor, openImageViewer } from '../../../../apps/desktop/src/lib/imageViewer'
import { isSheetOpen } from '../../../../apps/desktop/src/components/ui/sheetStack'
import { AUTOMATION_TEST_IDS } from '../../../../apps/desktop/src/lib/automationDom'
import { Dialog } from '../../../../apps/desktop/src/components/ui/Dialog'
import { Sheet } from '../../../../apps/desktop/src/components/ui/Sheet'
import type { ToastContextValue } from '../../../../apps/desktop/src/components/toastContext'
import * as platformMock from '../../../support/capacitorPlatformTestDouble'
import { fileZoomScript } from '../../../../apps/desktop/src/session/shared/preview/file-zoom'
import * as attachments from '../../../../apps/desktop/src/lib/files/attachmentBytes'
import * as fileHost from '../../../../apps/desktop/src/lib/fileHost'
import {
  clickElement,
  createNode,
  createReactHarness,
  renderWithAppProviders,
  waitForCondition,
} from '../../../support/testHarness'
vi.mock('../../../../apps/desktop/src/platform', () => import('../../../support/capacitorPlatformTestDouble'))
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } })

const IMAGES = [
  { url: 'https://example.test/one.png', alt: 'one' },
  { url: 'https://example.test/two.png', alt: 'two' },
]
const byTestId = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  platformMock.platform.kind = 'desktop'
  platformMock.platform.capabilities.readingZoomMemory = true
  // The viewer saves through the platform's saveFile (desktop: main's save dialog, see desktopSaveFile1623.test.ts).
  Object.assign(platformMock.platform, { saveFile: vi.fn(async () => ({ saved: true })) })
  // jsdom 没有 matchMedia;按「减少动态效果」回答,PhotoSwipe 的开合就不走动画,开关立即落定。
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
  harness.cleanup()
  vi.restoreAllMocks()
  // stubGlobal/defineProperty 补丁不会被 restoreAllMocks 撤销,显式清掉,防跨用例污染
  vi.unstubAllGlobals()
  delete (navigator as { clipboard?: unknown }).clipboard
  delete (window as NativeBackWindow).__guguNativeBackHandled
})

type NativeBackWindow = Window & { __guguNativeBackHandled?: boolean }
const nativeBackHandled = () => (window as NativeBackWindow).__guguNativeBackHandled === true

async function openViewer(options: { toast?: ToastContextValue['toast']; images?: Parameters<typeof openImageViewer>[0] } = {}) {
  await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null), options)
  await act(async () => openImageViewer(options.images ?? IMAGES, 0))
  await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer toolbar never mounted')
}

describe('ImagePreviewProvider', () => {
  it('downloads a chat file the way its message does, not by saving the drawn bytes', async () => {
    const download = vi.spyOn(attachments, 'downloadAttachment').mockResolvedValue()
    const fileSource = { kind: 'item' as const, itemId: 'photo' }
    await openViewer({ images: [{ ...IMAGES[0], fileSource, file: { name: 'one.png' } }] })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewDownload)!)
    await waitForCondition(() => download.mock.calls.length === 1, 'the chat file was not saved its own way')
    expect(download).toHaveBeenCalledWith(fileSource, 'one.png')
    expect((platformMock.platform as { saveFile?: unknown }).saveFile).not.toHaveBeenCalled()
  })

  it('quotes the viewed image from the phone toolbar', async () => {
    platformMock.platform.kind = 'capacitor'
    const quote = vi.fn()
    const instances = await capturePhotoSwipe()
    await openViewer({ images: [{ ...IMAGES[0], quote }] })
    await waitForCondition(() => instances[0]?.opener.isOpen, 'the viewer never opened')
    const more = document.querySelector<HTMLElement>('.gg-image-viewer__bar button[aria-haspopup="menu"]')
    expect(more).toBeTruthy()
    await clickElement(more!)
    const rows = document.querySelectorAll<HTMLElement>('[role=menuitem]')
    expect(rows).toHaveLength(1)
    await clickElement(rows[0])
    expect(quote).toHaveBeenCalledOnce()
  })

  it.each([1, 4])('keeps the current image rectangle when an original at %sx resolution arrives', async (resolution) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    const { default: PhotoSwipeCtor } = await import('photoswipe')
    const init = PhotoSwipeCtor.prototype.init
    const instances: PhotoSwipe[] = []
    vi.spyOn(PhotoSwipeCtor.prototype, 'init').mockImplementation(function (this: PhotoSwipe) {
      instances.push(this)
      return init.call(this)
    })
    const thumb = document.createElement('img')
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } })
    let finish!: (url: string) => void
    const original = new Promise<string>(resolve => { finish = resolve })
    const size = { width: 1200 * resolution, height: 800 * resolution }
    await openViewer({ images: [{ url: 'blob:thumbnail', alt: 'geometry', thumb, full: () => original, size }] })
    const pswp = instances[0]
    const slide = pswp.currSlide!
    expect(slide.width).toBe(size.width)
    await act(async () => {
      slide.zoomTo(1.8, { x: 400, y: 300 }, 0, true)
      slide.panTo(-160, -100)
    })
    const before = { width: slide.width * slide.currZoomLevel, height: slide.height * slide.currZoomLevel, ...slide.pan }
    await act(async () => finish('blob:original'))
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:original"]') !== null, 'original bytes were not displayed')
    const image = pswp.currSlide!.content.element as HTMLImageElement
    Object.defineProperties(image, { naturalWidth: { value: 1200 * resolution }, naturalHeight: { value: 800 * resolution } })
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(pswp.currSlide).toBe(slide)
    expect(slide.width).toBe(size.width)
    expect(slide.width * slide.currZoomLevel).toBeCloseTo(before.width)
    expect(slide.height * slide.currZoomLevel).toBeCloseTo(before.height)
    expect(slide.pan).toEqual({ x: before.x, y: before.y })
  })

  async function capturePhotoSwipe() {
    const { default: PhotoSwipeCtor } = await import('photoswipe')
    const init = PhotoSwipeCtor.prototype.init
    const instances: PhotoSwipe[] = []
    vi.spyOn(PhotoSwipeCtor.prototype, 'init').mockImplementation(function (this: PhotoSwipe) {
      instances.push(this)
      return init.call(this)
    })
    return instances
  }

  async function openAt(motion: boolean) {
    if (motion) vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    const { default: PhotoSwipeCtor } = await import('photoswipe')
    const init = PhotoSwipeCtor.prototype.init
    const instances: PhotoSwipe[] = []
    let levelAfterInit = 0
    vi.spyOn(PhotoSwipeCtor.prototype, 'init').mockImplementation(function (this: PhotoSwipe) {
      instances.push(this)
      const result = init.call(this)
      levelAfterInit = this.currSlide!.currZoomLevel
      return result
    })
    const thumb = document.body.appendChild(document.createElement('img'))
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 400 }, naturalHeight: { value: 200 } })
    thumb.getBoundingClientRect = () => new DOMRect(100, 100, 100, 50)
    await openViewer({ images: [{ url: 'https://example.test/one.png', alt: 'one', thumb }, { url: 'https://example.test/two.png', alt: 'two', thumb }] })
    return { pswp: instances[0], thumb, levelAfterInit }
  }

  it('opens from the thumbnail to the whole image over a ratio stored earlier; a zoom key steps from what is shown and stores nothing', async () => {
    // A ratio left by an earlier build (images remembered their zoom then): no image opens at it any more.
    localStorage.setItem('gugu.file-content-zoom.image', '1.4')
    const { pswp, thumb, levelAfterInit } = await openAt(true)
    const slide = pswp.currSlide!
    // init ends with the slide still at the thumbnail: that is what the opening zoom animates from.
    expect(levelAfterInit).toBeCloseTo(100 / 400)
    // Input during the opening does not zoom.
    const toggleZoom = vi.spyOn(slide, 'toggleZoom')
    slide.container.querySelector('.pswp__img')!.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 2, pointerType: 'mouse' }))
    expect(toggleZoom).not.toHaveBeenCalled()
    await act(async () => {
      await waitForCondition(() => !pswp.opener.isOpening, 'opening never ended')
    })
    expect(slide.zoomLevels.initial).toBe(1)
    expect(slide.currZoomLevel).toBe(slide.zoomLevels.initial)
    // Cmd+ from the focused viewer: one 1.2x step from what is shown; the stored ratio is neither read nor written.
    // jsdom has no checkVisibility; the viewer is shown.
    pswp.element!.checkVisibility = () => true
    pswp.element!.focus()
    expect(Function('document', 'CustomEvent', `return ${fileZoomScript('zoomIn')}`)(document, CustomEvent)).toBe(true)
    expect(slide.currZoomLevel).toBeCloseTo(1.2)
    expect(localStorage.getItem('gugu.file-content-zoom.image')).toBe('1.4')
    await act(async () => pswp.destroy())
    thumb.remove()
    localStorage.removeItem('gugu.file-content-zoom.image')
  })

  it('uses the centre of the image area for toolbar and keyboard zoom, and reports the clamped ratio', async () => {
    const { pswp, thumb } = await openAt(false)
    const slide = pswp.currSlide!
    const zoom = vi.spyOn(slide, 'zoomTo')
    const center = { x: 56 + slide.panAreaSize.x / 2, y: 41 + slide.panAreaSize.y / 2 }
    const button = pswp.element!.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!
    await clickElement(button)
    expect(zoom.mock.lastCall?.[1]).toEqual(center)
    pswp.element!.checkVisibility = () => true
    pswp.element!.focus()
    await act(async () => { Function('document', 'CustomEvent', `return ${fileZoomScript('zoomOut')}`)(document, CustomEvent) })
    expect(zoom.mock.lastCall?.[1]).toEqual(center)
    for (const requested of [0.001, 100]) {
      await act(async () => slide.zoomTo(requested, center, 0))
      const limit = requested < 1 ? slide.zoomLevels.min : slide.zoomLevels.max
      expect(slide.currZoomLevel).toBe(limit)
      expect(document.querySelector('[role="status"][data-shown="true"]')?.textContent).toBe(`${Math.round(limit / slide.zoomLevels.initial * 100)}%`)
    }
    thumb.remove()
  })

  it.each(['desktop', 'capacitor'] as const)('keeps the platform minimum for %s pinch and wheel gestures', async (kind) => {
    platformMock.platform.kind = kind
    const { pswp, thumb } = await openAt(false)
    const { min, fit } = pswp.currSlide!.zoomLevels
    expect(min).toBe(kind === 'desktop' ? fit / 2 : fit)
    thumb.remove()
  })

  it('waits for the opening zoom before fetching the original, which lands in the box its recorded size already set', async () => {
    let finish!: (url: string) => void
    const full = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    const instances = await capturePhotoSwipe()
    const thumb = document.body.appendChild(document.createElement('img'))
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 300 }, naturalHeight: { value: 200 } })
    thumb.getBoundingClientRect = () => new DOMRect(100, 100, 300, 200)
    await openViewer({ images: [{ url: 'blob:thumbnail', alt: 'small', thumb, full, size: { width: 3000, height: 2000 } }] })
    const pswp = instances[0]
    expect(pswp.opener.isOpening).toBe(true)
    expect(pswp.currSlide!.width).toBe(3000)
    // Its box is known: its pixels show as they come.
    expect((pswp.currSlide!.content.element as HTMLImageElement).style.visibility).toBe('')
    expect(full).not.toHaveBeenCalled()
    await act(async () => {
      await waitForCondition(() => !pswp.opener.isOpening && full.mock.calls.length === 1, 'the original never started')
    })
    const slide = pswp.currSlide!
    // Over the thumbnail it opened from, the viewer says the original is still coming (after a short delay: data-preview).
    await waitForCondition(() => !!document.querySelector('.gg-image-viewer__read[role=status][data-preview]'), 'no loading while the original is read')
    await act(async () => finish('blob:original'))
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:original"]') !== null, 'original bytes were not displayed')
    const image = slide.content.element as HTMLImageElement
    Object.defineProperties(image, { naturalWidth: { value: 3000 }, naturalHeight: { value: 2000 } })
    await act(async () => image.dispatchEvent(new Event('load')))
    await waitForCondition(() => !document.querySelector('.gg-image-viewer__read'), 'loading stayed after the original arrived')
    expect(slide.width).toBe(3000)
    expect(slide.currZoomLevel).toBe(slide.zoomLevels.initial)
    await act(async () => pswp.destroy())
    thumb.remove()
  })

  it('an original that cannot be read over the thumbnail it opened from keeps the thumbnail and can be read again', async () => {
    const full = vi.fn(async () => 'blob:original').mockRejectedValueOnce(new Error('original unavailable')), toast = vi.fn()
    const thumb = document.body.appendChild(document.createElement('img'))
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 300 }, naturalHeight: { value: 200 } })
    await openViewer({ toast, images: [{ url: 'blob:thumbnail', alt: 'small', thumb, full, size: { width: 3000, height: 2000 } }] })
    const retry = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('.gg-image-viewer__read button')
      if (!button) throw new Error('no way to read the original again')
      return button
    }, 5000)
    expect(document.querySelector('img.pswp__img[src="blob:thumbnail"]'), 'the thumbnail stays').not.toBeNull()
    expect(document.querySelector('.pswp__error-msg')).toBeNull()
    expect(toast).toHaveBeenCalledTimes(1)
    await clickElement(retry)
    await waitForCondition(() => !!document.querySelector('img.pswp__img[src="blob:original"]'), 'reading again did not bring the original')
    expect(full).toHaveBeenCalledTimes(2)
    thumb.remove()
  })

  it('without a recorded size, a thumbnail sets no box: the original\'s own pixels do, and it opens whole', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(window.innerWidth)
    let finish!: (url: string) => void
    const instances = await capturePhotoSwipe()
    const thumb = document.body.appendChild(document.createElement('img'))
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 300 }, naturalHeight: { value: 200 } })
    await openViewer({ images: [{ url: 'blob:thumbnail', alt: 'unrecorded', thumb, full: () => new Promise<string>(resolve => { finish = resolve }) }] })
    const pswp = instances[0]
    const slide = pswp.currSlide!
    // A thumbnail with an original to fetch is not the original: its natural size lays nothing out.
    expect(slide.width).toBe(window.innerWidth)
    const shown = slide.content.element as HTMLImageElement
    // On screen already, in the viewport-sized box: its pixels stay invisible until the box is theirs.
    expect(shown.isConnected).toBe(true)
    expect(shown.style.visibility).toBe('hidden')
    Object.defineProperties(shown, { naturalWidth: { value: 300, configurable: true }, naturalHeight: { value: 200, configurable: true } })
    await act(async () => shown.dispatchEvent(new Event('load')))
    // Laid out by these, the picture would open at thumbnail size and stay there once the original came.
    expect(slide.width).toBe(window.innerWidth)
    expect(shown.style.visibility).toBe('hidden')
    await act(async () => {
      await waitForCondition(() => !pswp.opener.isOpening, 'opening never ended')
    })
    await act(async () => finish('blob:original'))
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:original"]') !== null, 'original bytes were not displayed')
    const image = slide.content.element as HTMLImageElement
    Object.defineProperties(image, { naturalWidth: { value: 3000 }, naturalHeight: { value: 2000 } })
    await act(async () => image.dispatchEvent(new Event('load')))
    expect(slide.width).toBe(3000)
    expect(image.style.visibility).toBe('')
    expect(slide.currZoomLevel).toBe(slide.zoomLevels.initial)
    expect(slide.currZoomLevel).toBeLessThan(1)
    await act(async () => pswp.destroy())
    thumb.remove()
  })

  it('without a recorded size, an original that cannot be read says so instead of leaving an empty black slide', async () => {
    let fail!: (error: Error) => void
    const instances = await capturePhotoSwipe()
    const thumb = document.body.appendChild(document.createElement('img'))
    Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 300 }, naturalHeight: { value: 200 } })
    const toast = vi.fn()
    await openViewer({ toast, images: [{ url: 'blob:thumbnail', alt: 'unrecorded', thumb, full: () => new Promise<string>((_, reject) => { fail = reject }) }] })
    const pswp = instances[0]
    await act(async () => {
      await waitForCondition(() => !pswp.opener.isOpening, 'opening never ended')
    })
    await act(async () => fail(new Error('network down')))
    await waitForCondition(() => document.querySelector('.pswp__error-msg') !== null, 'the failure was not shown')
    expect(toast).toHaveBeenCalled()
    await act(async () => pswp.destroy())
    thumb.remove()
  })

  it('desktop backdrop is drawn at full strength: the modal scrim it is painted with carries the see-through, not a lower opacity', async () => {
    const instances = await capturePhotoSwipe()
    await openViewer()
    expect(instances[0].options.bgOpacity).toBe(1)
  })

  it('toggles fit and the enlarged size on mouse double click and leaves touch double taps to PhotoSwipe', async () => {
    const { pswp, thumb } = await openAt(false)
    const slide = pswp.currSlide!
    await act(async () => slide.zoomTo(1.4, undefined, 0))
    const image = slide.container.querySelector('.pswp__img')!
    const click = (pointerType: string) => act(async () => {
      image.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 2, pointerType, clientX: 200, clientY: 200 }))
      await waitForCondition(() => pswp.animations.activeAnimations.length === 0, 'zoom never finished')
    })
    expect(slide.currZoomLevel).toBeCloseTo(1.4)
    await click('touch')
    expect(slide.currZoomLevel).toBeCloseTo(1.4)
    await click('mouse')
    expect(slide.currZoomLevel).toBeCloseTo(1)
    await click('mouse')
    expect(slide.currZoomLevel).toBeCloseTo(2)
    thumb.remove()
  })

  it('a slide paged to opens whole after the one before it was zoomed, and nothing is stored', async () => {
    const { pswp, thumb } = await openAt(false)
    await act(async () => pswp.currSlide!.zoomTo(1.5, undefined, 0))
    await act(async () => pswp.next())
    expect(pswp.currIndex).toBe(1)
    expect(pswp.currSlide!.currZoomLevel).toBe(pswp.currSlide!.zoomLevels.initial)
    thumb.remove()
  })

  it('a click on an image without pixels yet counts as the background; one on a shown image does nothing', async () => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1280)
    const instances = await capturePhotoSwipe()
    await openViewer()
    const pswp = instances[0]
    const shown = document.createElement('img')
    Object.defineProperty(shown, 'naturalWidth', { value: 400 })
    const click = (target: Element) => {
      const event = new PointerEvent('pointerup', { pointerType: 'mouse' })
      Object.defineProperty(event, 'target', { value: target })
      pswp.dispatch('imageClickAction', { point: { x: 1, y: 1 }, originalEvent: event })
    }
    click(shown)
    expect(pswp.isDestroying).toBe(false)
    await act(async () => click(document.createElement('img')))
    expect(pswp.isDestroying).toBe(true)
  })

  it('shows the viewer before thumbnail bytes, then upgrades through the existing original loader', async () => {
    let showThumbnail!: (url: string) => void, showOriginal!: (url: string) => void
    const thumbnail = new Promise<string>(resolve => { showThumbnail = resolve })
    const original = new Promise<string>(resolve => { showOriginal = resolve })
    const full = vi.fn(() => original), release = vi.fn()
    await openViewer({ images: [{ url: '', alt: 'pending', preview: () => thumbnail, full, release }] })
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)).not.toBeNull()
    expect(full).not.toHaveBeenCalled()
    await act(async () => showThumbnail('blob:thumbnail'))
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:thumbnail"]') !== null, 'thumbnail was not displayed')
    expect(full).toHaveBeenCalledTimes(1)
    await act(async () => showOriginal('blob:original'))
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:original"]') !== null, 'original was not displayed')
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => release.mock.calls.length === 1, 'viewer-owned URLs were not released')
  })

  // Swapping the bytes of a picture already on screen flashes it, so a neighbour changes while it is still off screen.
  it('gives a neighbour its original before it is paged to when this device has it, and never downloads one', async () => {
    const thumbs = ['one', 'two', 'three'].map(name => {
      const thumb = document.body.appendChild(document.createElement('img'))
      Object.defineProperties(thumb, { complete: { value: true }, naturalWidth: { value: 300 }, naturalHeight: { value: 200 } })
      thumb.alt = name
      return thumb
    })
    const loaders = thumbs.map(thumb => vi.fn(async () => `blob:${thumb.alt}-original`))
    // This device has the first two originals, not the third.
    const images = thumbs.map((thumb, i) => ({
      url: `blob:${thumb.alt}-thumbnail`, alt: thumb.alt, thumb, size: { width: 3000, height: 2000 },
      full: loaders[i]!, kept: async () => (i < 2 ? loaders[i]!() : null),
    }))
    await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null), {})
    await act(async () => openImageViewer(images, 1))
    const shown = (src: string) => document.querySelector(`img.pswp__img[src="${src}"]`) !== null
    await waitForCondition(() => shown('blob:one-original') && shown('blob:two-original'), 'the kept neighbour kept its thumbnail')
    expect(loaders[2]).not.toHaveBeenCalled()
    thumbs.forEach(thumb => thumb.remove())
  })

  it.each(['File preview HTTP 503', 'File has no media preview'])('still displays the original when the thumbnail fails: %s', async (failure) => {
    const full = vi.fn(async () => 'blob:original'), toast = vi.fn()
    await openViewer({ toast, images: [{ url: '', alt: 'original available', preview: async () => { throw new Error(failure) }, full }] })
    await waitForCondition(() => document.querySelector('img.pswp__img[src="blob:original"]') !== null, 'available original was not displayed')
    expect(full).toHaveBeenCalledTimes(1)
    expect(toast).not.toHaveBeenCalled()
  })

  it('does not start the original when the thumbnail fails after closing', async () => {
    let failThumbnail!: (error: Error) => void
    const thumbnail = new Promise<string>((_resolve, reject) => { failThumbnail = reject })
    const full = vi.fn(async () => 'blob:original'), toast = vi.fn()
    await openViewer({ toast, images: [{ url: '', alt: 'closed', preview: () => thumbnail, full }] })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'viewer did not close')
    await act(async () => failThumbnail(new Error('File preview HTTP 503')))
    expect(full).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)).toBeNull()
  })

  it('reports a file read failure and retries it in the same viewer', async () => {
    const full = vi.fn(async () => 'blob:retried').mockRejectedValueOnce(new Error('original unavailable')), toast = vi.fn()
    await openViewer({ toast, images: [{ url: '', alt: 'unavailable', preview: async () => { throw new Error('File preview HTTP 503') }, full }] })
    await waitForCondition(() => toast.mock.calls.length > 0, 'file error was not reported')
    expect(full).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.pswp__error-msg')).not.toBeNull()
    const retry = document.querySelector<HTMLButtonElement>('.gg-image-viewer__read button')!
    expect(retry.textContent).toBe('重新读取')
    await clickElement(retry)
    await waitForCondition(() => !!document.querySelector('.pswp__img[src="blob:retried"]'), 'retry did not restore the image')
    expect(full).toHaveBeenCalledTimes(2)
  })

  it.each(['current', 'retried', 'paged away', 'closed'])('handles a rejected holder check while the failed photo is %s', async state => {
    const check = Promise.withResolvers<never>()
    const holder = vi.spyOn(fileHost, 'unreadableHolder').mockReturnValue(check.promise)
    const warnings = vi.spyOn(console, 'warn')
    const full = vi.fn(async () => 'blob:retried').mockRejectedValueOnce(new Error('original unavailable'))
    const toast = vi.fn()
    await openViewer({ toast, images: [
      { url: '', alt: 'unavailable', preview: async () => 'blob:thumbnail', full, resource: { kind: 'file', target: { kind: 'file', itemId: 'photo' } } },
      IMAGES[1],
    ] })
    await waitForCondition(() => !!document.querySelector('.gg-image-viewer__read button'), 'retry button did not appear')
    expect(holder).toHaveBeenCalledWith('photo')
    const retry = document.querySelector<HTMLButtonElement>('.gg-image-viewer__read button')!
    expect(full).toHaveBeenCalledOnce()
    if (state === 'retried') {
      await clickElement(retry)
      await waitForCondition(() => !!document.querySelector('.pswp__img[src="blob:retried"]'), 'retry did not restore the image')
    } else if (state === 'paged away') {
      await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewNext)!)
      await waitForCondition(() => !!byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)?.textContent?.includes('2 / 2'), 'still on the failed slide')
    } else if (state === 'closed') {
      await act(async () => {
        byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!.click()
        await waitForCondition(() => !byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay), 'viewer did not close')
      })
    }

    await act(async () => check.reject(new Error('holder unavailable')))
    if (state === 'current') {
      expect(toast).toHaveBeenCalledOnce()
      expect(toast).toHaveBeenCalledWith(expect.any(String), 'error', 'original unavailable')
      expect(full).toHaveBeenCalledOnce()
      await clickElement(retry)
      await waitForCondition(() => !!document.querySelector('.pswp__img[src="blob:retried"]'), 'manual retry failed')
    } else expect(toast).not.toHaveBeenCalled()
    expect(full).toHaveBeenCalledTimes(state === 'current' || state === 'retried' ? 2 : 1)
    expect(holder).toHaveBeenCalledOnce()
    expect(warnings.mock.calls.filter(([, fields]) => fields?.error === 'Error: holder unavailable')).toHaveLength(1)
  })

  it('closing while the thumbnail is pending never loads the original or reopens the viewer', async () => {
    let finish!: (url: string) => void
    const thumbnail = new Promise<string>(resolve => { finish = resolve }), full = vi.fn()
    await openViewer({ images: [{ url: '', alt: 'pending', preview: () => thumbnail, full }] })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'viewer did not close')
    await act(async () => finish('blob:late-thumbnail'))
    expect(full).not.toHaveBeenCalled()
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)).toBeNull()
  })

  it.each([
    [{}, 'Studio Mac 离线，上线后才能打开这个文件。'],
    [{ outdated: true as const }, 'Studio Mac · 请更新该设备上的咕咕，才能使用全部功能。'],
  ])('says beside "Read again" why the machine that keeps the file cannot hand it over', async (reason, text) => {
    vi.spyOn(fileHost, 'unreadableHolder').mockResolvedValue({ machine: 'Studio Mac', deviceId: 'device', itemId: 'photo', ...reason })
    const toast = vi.fn()
    await openViewer({ toast, images: [{ url: '', alt: 'unreadable', preview: async () => { throw new Error('unavailable') }, resource: { kind: 'file', target: { kind: 'file', itemId: 'photo' } } }] })
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)?.textContent?.includes(text) === true, 'holder notice was not shown in the viewer')
    expect(fileHost.unreadableHolder).toHaveBeenCalledWith('photo')
    expect(toast).not.toHaveBeenCalled()
  })
  it('打开后是一个 aria-modal 的对话层,带计数;左右键翻页', async () => {
    await openViewer()
    const overlay = byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)!
    expect(overlay.getAttribute('role')).toBe('dialog')
    expect(overlay.getAttribute('aria-modal')).toBe('true')
    expect(overlay.textContent).toContain('1 / 2')
    expect((byTestId(AUTOMATION_TEST_IDS.imagePreviewPrev) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await waitForCondition(() => overlay.textContent?.includes('2 / 2') ?? false, 'ArrowRight did not advance')
    expect((byTestId(AUTOMATION_TEST_IDS.imagePreviewNext) as HTMLButtonElement).disabled).toBe(true)
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewPrev)).not.toBeNull()
  })

  it('offers no paging for a picture on its own, and leaves room beside several for the arrows', async () => {
    const instances = await capturePhotoSwipe()
    await openViewer({ images: IMAGES.slice(0, 1) })
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewPrev)).toBeNull()
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewNext)).toBeNull()
    const sides = (padding: unknown) => { const { left, right } = padding as { left: number; right: number }; return [left, right] }
    const padding = () => { const pswp = instances.at(-1)!; return pswp.options.paddingFn!(pswp.viewportSize, pswp.currSlide!.data, 0) }
    expect(sides(padding())).toEqual([0, 0])
    await act(async () => instances[0].destroy())
    await openViewer()
    expect(sides(padding())).toEqual([56, 56])
  })

  it('selects the last image from the thumbnail strip and updates both navigation controls', async () => {
    const thumb = document.createElement('img')
    thumb.src = 'https://example.test/tiny-one.png'
    await openViewer({ images: [{ ...IMAGES[0], thumb }, IMAGES[1]] })
    const toggle = document.querySelector<HTMLButtonElement>('.gg-image-viewer__bar button[aria-expanded]')!
    await clickElement(toggle)
    const thumbnails = document.querySelectorAll<HTMLButtonElement>('.gg-image-viewer__gallery button')
    expect(thumbnails).toHaveLength(2)
    expect(thumbnails[0].querySelector('img')?.src).toBe(thumb.src)
    expect(thumbnails[0].getAttribute('aria-current')).toBe('true')
    await clickElement(thumbnails[1])
    await waitForCondition(() => thumbnails[1].getAttribute('aria-current') === 'true', 'selected thumbnail did not change')
    expect(thumbnails[0].hasAttribute('aria-current')).toBe(false)
    expect((byTestId(AUTOMATION_TEST_IDS.imagePreviewPrev) as HTMLButtonElement).disabled).toBe(false)
    expect((byTestId(AUTOMATION_TEST_IDS.imagePreviewNext) as HTMLButtonElement).disabled).toBe(true)
  })

  it('手机形态:左上是返回(先于占位),操作钮都是触控尺寸,没有左右箭头', async () => {
    platformMock.platform.kind = 'capacitor'
    await openViewer()
    const close = byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!
    const bar = close.parentElement!
    expect(bar.firstElementChild).toBe(close)
    for (const id of [AUTOMATION_TEST_IDS.imagePreviewClose, AUTOMATION_TEST_IDS.imagePreviewCopy, AUTOMATION_TEST_IDS.imagePreviewDownload]) {
      expect(byTestId(id)!.hasAttribute('data-mobile')).toBe(true)
    }
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewNext)).toBeNull()
  })

  it('rapid repeat clicks while the viewer is loading or animating open leave exactly one viewer', async () => {
    // Animations on: PhotoSwipe stays in its opening transition in jsdom, the window where a second layer used to stack.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
    const release = vi.fn()
    const { default: PhotoSwipeCtor } = await import('photoswipe')
    const init = PhotoSwipeCtor.prototype.init
    const instances: PhotoSwipe[] = []
    vi.spyOn(PhotoSwipeCtor.prototype, 'init').mockImplementation(function (this: PhotoSwipe) {
      instances.push(this)
      return init.call(this)
    })
    await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null))
    await act(async () => { openImageViewer(IMAGES, 0); openImageViewer([{ ...IMAGES[1], release }], 0) })
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer toolbar never mounted')
    await act(async () => openImageViewer(IMAGES, 1))
    await act(async () => { await import('photoswipe') })
    expect(instances).toHaveLength(1)
    expect(document.querySelectorAll('.pswp')).toHaveLength(1)
    expect(release).toHaveBeenCalledOnce()
    // PhotoSwipe's own transition fallback timer settles the opening; then the one layer closes cleanly.
    await waitForCondition(() => !instances[0].opener.isOpening, 'opening animation never settled')
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => document.querySelector('.pswp') === null, 'viewer did not close')
  })

  it('opens again after the previous viewer closed', async () => {
    await openViewer()
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'overlay was not removed')
    await act(async () => openImageViewer(IMAGES, 1))
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)?.textContent?.includes('2 / 2') ?? false, 'viewer did not reopen')
    expect(document.querySelectorAll('.pswp')).toHaveLength(1)
  })

  // A pop-out window (aux-window-host) is another document drawn by this renderer: the viewer opens there, and its keys
  // are that window's. Before, it opened in the main window's body, behind the pop-out, and the click looked dead.
  it('opens in the window its thumbnail is in, and closes by Escape there', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const popOut = frame.contentWindow as Window & typeof globalThis
    Object.assign(popOut, { matchMedia: window.matchMedia })
    const thumb = popOut.document.createElement('img')
    popOut.document.body.append(thumb)
    await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null))
    await act(async () => openImageViewer([{ ...IMAGES[0], thumb }], 0))
    const inPopOut = (id: string) => popOut.document.querySelector(`[data-testid="${id}"]`)
    await waitForCondition(() => inPopOut(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer did not open in the pop-out')
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)).toBeNull()
    await act(async () => {
      popOut.document.body.dispatchEvent(new popOut.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await waitForCondition(() => inPopOut(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'Escape in the pop-out did not close the viewer')
    frame.remove()
  })

  // shuxue 12-12: a click on the blank band under the picture closed the image window, though it was inside the window.
  const taps = [false, true].flatMap(ownWindow => ['mouse', 'touch', 'pen'].flatMap(pointerType =>
    ['backdrop', 'unloaded', 'loaded'].map(surface => ({ ownWindow, pointerType, surface }))))
  for (const pointerType of ['touch', 'pen']) taps.push({ ownWindow: true, pointerType, surface: 'loaded after release' })
  it.each(taps)('$pointerType on $surface (own window: $ownWindow)', async ({ ownWindow, pointerType, surface }) => {
    const instances = await capturePhotoSwipe()
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const view = frame.contentWindow as Window & typeof globalThis
    Object.assign(view, { matchMedia: window.matchMedia })
    const close = vi.fn(async () => {})
    if (ownWindow) vi.stubGlobal('__GUGU_SESSIONPAGE_VIEW_REQUESTS__', { openChat: vi.fn(), openImageWindow: async () => ({ win: view, drawn() {}, close }) })
    const thumb = view.document.createElement('img')
    view.document.body.append(thumb)
    try {
      await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null))
      await act(async () => openImageViewer([{ ...IMAGES[0], thumb }], 0))
      const backdrop = () => view.document.querySelector<HTMLElement>('.pswp__item')
      await waitForCondition(() => backdrop() !== null, 'viewer did not open')
      const image = view.document.querySelector<HTMLImageElement>('img.pswp__img:not(.pswp__img--placeholder)')!
      const target = surface === 'backdrop' ? backdrop()! : image
      if (surface === 'loaded') Object.defineProperty(image, 'naturalWidth', { value: 400 })
      const handled = vi.fn()
      const mouse = pointerType === 'mouse'
      instances[0].on(mouse ? surface === 'backdrop' ? 'bgClickAction' : 'imageClickAction' : 'tapAction', handled)
      await act(async () => {
        for (const type of ['pointerdown', 'pointerup']) {
          target.dispatchEvent(new view.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 40, pointerId: 1, pointerType, isPrimary: true }))
        }
        if (surface === 'loaded after release') {
          expect(image.naturalWidth).toBe(0)
          expect(handled).not.toHaveBeenCalled()
          Object.defineProperty(image, 'naturalWidth', { value: 400 })
        }
        // Wait for PhotoSwipe to resolve the single tap after its double-tap window.
        await waitForCondition(() => handled.mock.calls.length === 1, 'PhotoSwipe did not handle the gesture')
      })
      const dismiss = surface === 'loaded' ? !mouse : !ownWindow
      if (dismiss) await waitForCondition(() => backdrop() === null, 'the viewer did not close')
      else expect(backdrop()).not.toBeNull()
      expect(close).toHaveBeenCalledTimes(ownWindow && dismiss ? 1 : 0)
    } finally {
      frame.remove()
    }
  })

  it('gives the thumbnail strip room in its own window and restores the previous width on close', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const view = frame.contentWindow as Window & typeof globalThis
    Object.assign(view, { matchMedia: window.matchMedia, outerWidth: 1143, outerHeight: 896 })
    Object.defineProperty(view.screen, 'availWidth', { configurable: true, value: 1300 })
    const resize = vi.spyOn(view, 'resizeTo').mockImplementation((width) => { Object.assign(view, { outerWidth: width }) })
    const bounds = view.HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(view.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('.gg-image-viewer__gallery') ? new DOMRect(0, 0, 216, 855) : bounds.call(this)
    })
    vi.stubGlobal('__GUGU_SESSIONPAGE_VIEW_REQUESTS__', { openChat: vi.fn(), openImageWindow: async () => ({ win: view, drawn() {}, close: async () => {} }) })
    try {
      await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null))
      await act(async () => openImageViewer(IMAGES, 0))
      const toggle = () => view.document.querySelector<HTMLButtonElement>('.gg-image-viewer__bar button[aria-expanded]')
      await waitForCondition(() => toggle() !== null, 'thumbnail control did not open in the image window')
      await clickElement(toggle()!)
      expect(resize).toHaveBeenLastCalledWith(1300, 896)
      await clickElement(toggle()!)
      expect(resize).toHaveBeenLastCalledWith(1143, 896)
      await clickElement(toggle()!)
      await clickElement(view.document.querySelector<HTMLElement>('[data-testid="image-preview-edit"]')!)
      await waitForCondition(() => view.outerWidth === 1143, 'entering the editor kept the expanded window')
      expect(view.document.querySelector('[data-gallery]')).toBeNull()
    } finally {
      frame.remove()
    }
  })

  it('replaces an expanded gallery with the next request’s window bounds and keeps its handle open', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const imageWindow = frame.contentWindow!
    Object.assign(imageWindow, { matchMedia: window.matchMedia })
    const closeFirst = vi.fn(async () => {})
    const closeSecond = vi.fn(async () => {})
    Object.assign(imageWindow, { outerWidth: 1100, outerHeight: 850 })
    Object.defineProperty(imageWindow.screen, 'availWidth', { configurable: true, value: 1600 })
    const prototype = (imageWindow as Window & typeof globalThis).HTMLElement.prototype
    const bounds = prototype.getBoundingClientRect
    vi.spyOn(prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('.gg-image-viewer__gallery') ? new DOMRect(0, 0, 216, 809) : bounds.call(this)
    })
    vi.spyOn(imageWindow, 'resizeTo').mockImplementation((width) => { Object.assign(imageWindow, { outerWidth: width }) })
    const openImageWindow = vi.fn()
      .mockResolvedValueOnce({ win: imageWindow, drawn: vi.fn(), close: closeFirst })
      .mockImplementationOnce(async () => {
        imageWindow.resizeTo(825, 850)
        return { win: imageWindow, drawn: vi.fn(), close: closeSecond }
      })
    vi.stubGlobal('__GUGU_SESSIONPAGE_VIEW_REQUESTS__', { openChat: vi.fn(), openImageWindow })
    const { default: PhotoSwipeCtor } = await import('photoswipe')
    const init = PhotoSwipeCtor.prototype.init
    const instances: PhotoSwipe[] = []
    vi.spyOn(PhotoSwipeCtor.prototype, 'init').mockImplementation(function (this: PhotoSwipe) {
      instances.push(this)
      return init.call(this)
    })
    try {
      await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null))
      const inWindow = () => imageWindow.document.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.imagePreviewClose}"]`)
      await act(async () => openImageViewer(IMAGES, 0))
      await waitForCondition(() => inWindow() !== null && instances[0]?.opener.isOpen, 'first window did not open')
      const zoom = vi.spyOn(instances[0].currSlide!, 'zoomTo')
      const reset = new (imageWindow as Window & typeof globalThis).KeyboardEvent('keydown', { key: '0', ctrlKey: true, bubbles: true, cancelable: true })
      inWindow()!.dispatchEvent(reset)
      expect(reset.defaultPrevented).toBe(true)
      expect(zoom).toHaveBeenCalled()
      expect(openImageWindow).toHaveBeenCalledOnce()
      expect(instances[0].currSlide?.data.src).toBe(IMAGES[0].url)
      await clickElement(imageWindow.document.querySelector<HTMLButtonElement>('.gg-image-viewer__bar button[aria-expanded]')!)
      expect(imageWindow.outerWidth).toBe(1316)
      await act(async () => openImageViewer([IMAGES[1]], 0))
      await waitForCondition(() => inWindow() !== null && instances[1]?.opener.isOpen, 'second picture did not replace the first')
      expect(openImageWindow).toHaveBeenCalledTimes(2)
      expect(instances[1].currSlide?.data.src).toBe(IMAGES[1].url)
      expect(imageWindow.outerWidth).toBe(825)
      expect(imageWindow.document.querySelector('[data-gallery]')).toBeNull()
      expect(imageWindow.document.querySelectorAll('.pswp')).toHaveLength(1)
      expect(closeFirst).not.toHaveBeenCalled()
      await clickElement(inWindow()!)
      await waitForCondition(() => inWindow() === null, 'picture did not close')
      expect(closeSecond).toHaveBeenCalledOnce()
    } finally {
      frame.remove()
    }
  })

  it('关闭后整层从 DOM 里拿掉', async () => {
    await openViewer()
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)!)
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'overlay was not removed')
    expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewClose)).toBeNull()
  })

  // @@@native-back-bridge:安卓壳把返回键翻成这句 JS(MainActivity.java 的 dispatchBackToWeb),再读 handled。
  // 查看器与 Sheet 同一个栈:返回键只关栈顶的查看器,压在下面的 Sheet 不动;页面那一层按 isSheetOpen() 让路
  // (由 sheetNativeBack.test 钉住)。
  it('安卓返回键只关查看器,压在下面的 Sheet 不跟着关', async () => {
    const sheetClose = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(ImagePreviewProvider, null, createNode(Sheet, { onClose: sheetClose, ariaLabel: 'history', children: 'history body' })),
    )
    await act(async () => openImageViewer(IMAGES, 0))
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer toolbar never mounted')
    expect(isSheetOpen()).toBe(true)
    const handled = await act(async () => {
      (window as NativeBackWindow).__guguNativeBackHandled = false
      window.dispatchEvent(new CustomEvent('gugu:native-back'))
      return nativeBackHandled()
    })
    expect(handled).toBe(true)
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'native back did not close the viewer')
    expect(sheetClose).not.toHaveBeenCalled()
    expect(isSheetOpen()).toBe(true)
  })

  // code review 找出的回归:会话页扩展详情(Base UI 对话框)里 README 的图点开后,一下 Esc 把对话框也关了。
  it('Esc 只关查看器,不连带关掉压在它下面的 Base UI 对话框', async () => {
    const onOpenChange = vi.fn()
    await renderWithAppProviders(
      harness,
      createNode(
        ImagePreviewProvider,
        null,
        createNode(Dialog.Root, { open: true, onOpenChange }, createNode(Dialog.Portal, null, createNode(Dialog.Popup, null, 'extension detail'))),
      ),
    )
    await act(async () => openImageViewer(IMAGES, 0))
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer toolbar never mounted')
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'Escape did not close the viewer')
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('Esc 关查看器,不冒泡到底下的页面(否则顺手把底下的面板也关了)', async () => {
    await openViewer()
    const pageBehind = vi.fn()
    window.addEventListener('keydown', pageBehind)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    window.removeEventListener('keydown', pageBehind)
    expect(pageBehind).not.toHaveBeenCalled()
    await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'Escape did not close the viewer')
  })

  it('closes the image viewer without closing a tab, then restores the normal tab shortcut', async () => {
    const previousPlatform = document.documentElement.dataset.platform
    const mac = detectPlatform() === 'mac'
    document.documentElement.dataset.platform = mac ? 'mac' : 'win'
    const tabs = ['conversation', 'first file', 'second file']
    const dispose = commandRegistry.register({
      scopeId: 'session-sub',
      getCommands: () => [{ id: 'session.tabClose', execute: () => { tabs.pop() } }],
    })
    const pressClose = async (target: EventTarget) => act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'w', code: 'KeyW', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true,
      }))
    })
    try {
      await renderWithAppProviders(harness, createNode(ImagePreviewProvider, null, createNode(KeyboardDispatcher, null)))
      await pressClose(document.body)
      expect(tabs).toEqual(['conversation', 'first file'])

      await act(async () => openImageViewer(IMAGES))
      await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewClose) !== null, 'viewer toolbar never mounted')
      await pressClose(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)!)
      expect(tabs).toEqual(['conversation', 'first file'])
      await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'close shortcut did not remove the viewer')

      await pressClose(document.body)
      expect(tabs).toEqual(['conversation'])
    } finally {
      await act(async () => dispose())
      if (previousPlatform === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previousPlatform
    }
  })

  it.each([
    ['mac', 'Escape'], ['mac', 'w'], ['win', 'Escape'], ['win', 'w'],
  ] as const)('leaves %s %s to the composing input', async (platform, key) => {
    const previousPlatform = document.documentElement.dataset.platform
    document.documentElement.dataset.platform = platform
    try {
      await openViewer()
      const overlay = byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)!
      const input = document.createElement('input')
      overlay.append(input)
      await act(async () => {
        input.focus()
        input.dispatchEvent(new CompositionEvent('compositionstart', { data: 'zhong', bubbles: true }))
      })
      const event = new KeyboardEvent('keydown', {
        key, code: key === 'w' ? 'KeyW' : 'Escape', metaKey: key === 'w' && platform === 'mac',
        ctrlKey: key === 'w' && platform === 'win', isComposing: true, bubbles: true, cancelable: true,
      })
      await act(async () => { input.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(input)
      expect(byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)).toBe(overlay)
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionend', { data: '中', bubbles: true })) })
      await act(async () => { overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
      await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'viewer did not close after composition')
    } finally {
      if (previousPlatform === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previousPlatform
    }
  })

  it.each(['mac', 'win'] as const)('closes the viewer with the %s platform shortcut', async (platform) => {
    const previousPlatform = document.documentElement.dataset.platform
    document.documentElement.dataset.platform = platform
    try {
      await openViewer()
      const overlay = byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay)!
      const event = new KeyboardEvent('keydown', {
        key: 'w', code: 'KeyW', metaKey: platform === 'mac', ctrlKey: platform === 'win', bubbles: true, cancelable: true,
      })
      await act(async () => { overlay.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(true)
      await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewOverlay) === null, 'platform shortcut did not remove the viewer')
    } finally {
      if (previousPlatform === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previousPlatform
    }
  })

  it.each([
    ['https://example.test/one.png?crop=200/300', 'one.png'],
    ['../charts/two.png#view/2', 'two.png'],
    ['//example.test/a%2Fb%23c.png#frame', 'a%2Fb%23c.png'],
    ['https://example.test?size=1/2', 'image.png'],
    ['/gallery/?size=1/2', 'image.png'],
    ['blob:https://example.test/id', 'image.png'],
    ['data:image/png;base64,AAAA', 'image.png'],
  ] as const)('takes the save name only from the path of %s', (url, expected) => {
    expect(downloadNameFor({ url }, 'image/png')).toBe(expected)
  })

  // @@@1892 - the image is fetched as a blob first (a cross-origin URL is never handed to a download), then saved by the
  // platform under the file's own name.
  it.each([
    ['file metadata', { name: '截图.v2', contentType: 'image/png' }, '截图.v2.png'],
    ['the original blob MIME', { name: '截图.v2', contentType: undefined }, '截图.v2.png'],
    ['a JPEG alias', { name: 'photo.jpeg', contentType: 'image/jpeg' }, 'photo.jpeg'],
    ['the URL without file metadata', undefined, 'one.png'],
  ] as const)('saves %s as the fetched blob, independently of alt text', async (_label, file, expected) => {
    const pngBlob = new Blob(['png-bytes'], { type: file?.contentType ?? 'image/png' })
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => pngBlob }))
    vi.stubGlobal('fetch', fetchMock)
    const saveFile = vi.fn(async () => ({ saved: true }))
    Object.assign(platformMock.platform, { saveFile })
    await openViewer({ images: [{ ...IMAGES[0]!, file }] })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewDownload)!)
    await waitForCondition(() => saveFile.mock.calls.length > 0, 'the image was never saved')
    expect(saveFile).toHaveBeenCalledWith(pngBlob, expected, expect.anything(), expect.any(AbortSignal), expect.any(Function))
    // credentials: 'include' 配 storage 的 Access-Control-Allow-Origin: * 会直接 CORS 失败
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/one.png')
  })

  it('shows the sanitized download cause instead of a generic failure', async () => {
    const error = new Error('Storage access denied /Users/test/private sk-synthetic-secret\nstack detail')
    const toast = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error))
    await openViewer({ toast })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewDownload)!)
    expect(toast).toHaveBeenCalledWith('无法下载图片', 'error', 'Storage access denied [path] [redacted token]')
  })

  // @@@1892 - Promise 值的 ClipboardItem 要 Chrome 122+,产品 Electron 28 = Chromium 120,
  // 复制必须先 await 拿到 Blob 再构造 ClipboardItem。
  it.each([{ denied: false, mobile: false }, { denied: true, mobile: false }, { denied: false, mobile: true }, { denied: true, mobile: true }])('awaits PNG bytes and reports the actual clipboard outcome (denied=$denied, mobile=$mobile)', async ({ denied, mobile }) => {
    if (mobile) platformMock.platform.kind = 'capacitor'
    const pngBlob = new Blob(['png-bytes'], { type: 'image/png' })
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => pngBlob }))
    vi.stubGlobal('fetch', fetchMock)
    const constructedValues: unknown[] = []
    class FakeClipboardItem {
      constructor(items: Record<string, unknown>) {
        constructedValues.push(items['image/png'])
      }
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    const write = vi.fn(async () => { if (denied) throw new Error('Clipboard permission denied') })
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
    vi.stubGlobal('isSecureContext', true)
    const toast = vi.fn()
    await openViewer({ toast })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewCopy)!)
    await waitForCondition(() => write.mock.calls.length > 0, 'clipboard.write was never called')
    expect(constructedValues).toHaveLength(1)
    expect(constructedValues[0]).toBe(pngBlob)
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/one.png')
    if (mobile && !denied) {
      await waitForCondition(() => byTestId(AUTOMATION_TEST_IDS.imagePreviewCopy)?.getAttribute('aria-label') === '图片已复制', 'copy success was not announced')
      expect(document.querySelector('output[aria-live]')?.textContent).toBe('图片已复制')
      expect(toast).not.toHaveBeenCalled()
    } else {
      await waitForCondition(() => toast.mock.calls.length > 0, 'clipboard outcome was never shown')
      if (denied) expect(toast).toHaveBeenCalledWith('无法复制图片', 'error', 'Clipboard permission denied')
      else expect(toast).toHaveBeenCalledWith('图片已复制', 'success')
      if (mobile) expect(document.querySelector('output[aria-live]')?.textContent).toBe('')
    }
  })

  it.each([true, false])('releases the JPEG URL after PNG encoding (encoded=%s)', async encoded => {
    const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' })
    const png = new Blob(['png'], { type: 'image/png' })
    const toast = vi.fn()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => jpeg }))
    await openViewer({ toast })
    const drawImage = vi.fn()
    const context: Pick<CanvasRenderingContext2D, 'drawImage'> = { drawImage }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(receive => receive(encoded ? png : null))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:clipboard-jpeg')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.stubGlobal('Image', class {
      naturalWidth = 320
      naturalHeight = 200
      onload?: () => void
      set src(_url: string) { queueMicrotask(() => this.onload?.()) }
    })
    const clipboardItem = vi.fn()
    vi.stubGlobal('ClipboardItem', class { constructor(items: Record<string, Blob>) { clipboardItem(items) } })
    vi.stubGlobal('isSecureContext', true)
    const write = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true })
    await clickElement(byTestId(AUTOMATION_TEST_IDS.imagePreviewCopy)!)
    await waitForCondition(() => toast.mock.calls.length > 0, 'clipboard outcome was never shown')
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:clipboard-jpeg')
    expect(drawImage).toHaveBeenCalledOnce()
    if (encoded) expect(clipboardItem).toHaveBeenCalledExactlyOnceWith({ 'image/png': png })
    else expect(write).not.toHaveBeenCalled()
  })

})
