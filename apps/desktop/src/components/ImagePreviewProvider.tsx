import { fileReader } from '@/lib/files/fileAccess';
import { holdIOSImageViewerChrome } from '../platform/capacitorShellChrome'
import { messageForUser } from '@/lib/userFacingError';
import { transferBudgetText } from '@/lib/files/transferBudgetText';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys'
import { useTranslation } from 'react-i18next'
import type { FileProgress } from '@gugu/core/shared/fileResolver'
import { holdOpenLayer } from '@gugu/session-shared/open-layer'
import type PhotoSwipe from 'photoswipe'
import type { Bounds, PhotoSwipeOptions, SlideData } from 'photoswipe'
import 'photoswipe/style.css'
import './imagePreview.css'
import { X, Download, Copy, Check, ChevronLeft, Pencil, ArrowLeft, ArrowRight, LayoutGrid, Minus, Plus, Maximize2, RotateCcw, PhoneImageRotateLeft, MoreHorizontal } from '@/lib/icons'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'
import { DUR_SLOW_MS, EASE } from '@/styles/motion'
import { useToast } from './toastContext'
import { useBackLayer } from './ui/sheetStack'
import { DropdownMenu } from './ui/Menu'
import { IconButton } from './ui/IconButton'
import { Button } from './ui/Button'
import { MobileFileContextMenu } from './preview/MobileFileContextMenu'
import { bindFileViewerMenu } from './preview/file-viewer-menu'
import { quoteChatFile } from './preview/quote-preview-file'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { fetchBlob } from '../lib/download'
import { saveWithFeedback } from '../lib/files/saveFeedback'
import { downloadAttachment } from '../lib/files/attachmentBytes'
import { keepFile } from '../lib/files/keepFile'
import { DesktopFileMenu } from './chat/DesktopFileMenu'
import { canWriteImageToClipboard, writeImageBlobToClipboard } from '../lib/imageClipboard'
import { rendererLogger } from '../lib/log'
import { holderText, unreadableHolder } from '../lib/fileHost'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { requestDocument } from '@renderer/app/aux-layers'
import { useMobileShell } from '../hooks/useMobileShell'
import { readRendererPlatform } from '../lib/window-chrome'
import { readSessionpageViewRequestBridge } from '../lib/sessionpageViewRequestBridge'
import { bindFileZoom, showZoomRatio } from './preview/file-content-zoom'
import { bindImageRotation, canRotateViewedImage, rotateViewedImage } from './preview/image-rotation'
import { type ZoomCommand, clampZoom, pinchZoom, zoomForCommand } from '@gugu/session-shared/zoom';
import { usesPhoneFlight, wirePhoneFlight } from './preview/image-viewer-phone-flight'
import {
  decodedSizeOf,
  thumbnailImage,
  downloadNameFor,
  isLongImage,
  registerImageViewerHost,
  thumbBoundsFor,
  zoomLevelsFor,
  type ImageViewerItem,
  type ImageViewerRequest,
} from '../lib/imageViewer'

// 全 app 唯一的看图查看器(PhotoSwipe)的宿主:把请求翻成 PhotoSwipe 选项、把工具栏 portal 进它的根、
// 查看器开着时接住返回键与 Esc。调用方经 lib/imageViewer 进来。

const log = rendererLogger('media/image-viewer')
const AnnotateEditor = lazy(() => import('./imageAnnotate/AnnotateEditor'))
/** PhotoSwipe 处理完的方向键不再冒泡到底下的页面。 */
const VIEWER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
const VIEWER_BAR_HEIGHT = 41
/** Room beside the pictures for the paging arrows (36 + 12 to the edge + 8): they never cover what a picture says. */
const VIEWER_SIDE = 56
const sideFor = (count: number) => count > 1 ? VIEWER_SIDE : 0
const PRELOADER_DELAY_MS = 300
/**
 * 查看器的根铺在 Windows 标题栏行下面(tokens.css @@@window-layer),而 PhotoSwipe 默认把整个窗口当视口、
 * 指针与缩略图都按窗口坐标算。它的三处几何都要换成「根的盒子」:视口高度、指针偏移、起落位置。
 * 行高读查看器所在那个文档的 --window-titlebar-height(主窗:main.tsx 按平台写;单独成窗的窗没有这一行,是 0)。
 */
const viewerTop = (view: ViewerWindow) => parseFloat(view.getComputedStyle(view.document.body).getPropertyValue('--window-titlebar-height')) || 0

type ViewerSlide = SlideData & { item: ImageViewerItem; sizeKnown: boolean; warmed?: boolean; upgraded?: boolean; original?: string; fraction?: number; stalled?: boolean; retry?: () => void; why?: string }

function slideFor(item: ImageViewerItem, view: ViewerWindow): ViewerSlide {
  // 另有原图可取时,缩略图的 natural 尺寸不是原图的:不拿它排版
  const size = item.size ?? (item.full || item.preview ? null : decodedSizeOf(item.thumb))
  return {
    src: item.url,
    ...(item.preview ? { type: 'image' } : {}),
    alt: item.alt,
    // 尺寸未知时按视口占位(宽为 0 PhotoSwipe 不加载图),第一份像素到了定一次,之后不再变
    width: size?.width ?? view.innerWidth,
    height: size?.height ?? view.innerHeight,
    msrc: size ? item.url : undefined,
    item,
    sizeKnown: Boolean(size),
  }
}

/** env(safe-area-inset-*) 在 JS 里读不到,借探针元素算成 px。 */
function readSafeAreaPadding() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const insets = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0, left: 0, right: 0 }
  probe.remove()
  return insets
}

function zoomOption(pick: 'initial' | 'secondary' | 'max'): PhotoSwipeOptions['initialZoomLevel'] {
  return ({ elementSize, panAreaSize, fit }) => {
    if (!elementSize || !panAreaSize) throw new Error('PhotoSwipe asked for zoom levels before measuring the slide')
    return zoomLevelsFor({ width: elementSize.x, height: elementSize.y }, { width: panAreaSize.x, height: panAreaSize.y }, fit)[pick]
  }
}

function zoomImageForCommand(pswp: PhotoSwipe, command: ZoomCommand, duration: number) {
  const slide = pswp.currSlide
  if (!slide) return
  const padding = pswp.options.paddingFn?.(pswp.viewportSize, slide.data, slide.index)
  const center = { x: (padding?.left ?? 0) + slide.panAreaSize.x / 2, y: (padding?.top ?? 0) + slide.panAreaSize.y / 2 }
  const initial = slide.zoomLevels.initial
  slide.zoomTo(initial * zoomForCommand(slide.currZoomLevel / initial, command), center, duration)
}

function toggleImageSize(slide: PhotoSwipe['currSlide'], zoomSmallImage = false) {
  if (!slide) return
  // With no pointer anchor PhotoSwipe centres the picture in its available pan area.
  const original = zoomSmallImage && slide.zoomLevels.initial === 1 ? slide.zoomLevels.secondary : 1
  slide.zoomTo(slide.currZoomLevel === slide.zoomLevels.initial ? original : slide.zoomLevels.initial, undefined, DUR_SLOW_MS)
}

function viewerOptions(request: ImageViewerRequest, view: ViewerWindow, mobile: boolean, errorMsg: string, ownWindow: boolean): PhotoSwipeOptions {
  return {
    dataSource: request.items.map(item => slideFor(item, view)),
    // In the window the picture was asked for (patches/photoswipe@5.4.4.patch makes PhotoSwipe live in this element's window).
    appendToEl: view.document.body,
    index: request.index,
    mainClass: 'gg-image-viewer',
    // 手机上开、关、下拉由 image-viewer-phone-flight 画(#3311),PhotoSwipe 自己瞬开瞬关
    // 在自己那扇窗里:窗就是查看器,露出来时已经画好(aux-window-host),缩略图在另一扇窗里 —— 不从缩略图飞出来
    showHideAnimationType: ownWindow || usesPhoneFlight(mobile, request.items[request.index]) ? 'none' : 'zoom',
    showAnimationDuration: DUR_SLOW_MS,
    hideAnimationDuration: DUR_SLOW_MS,
    zoomAnimationDuration: DUR_SLOW_MS,
    easing: `cubic-bezier(${EASE.join(', ')})`,
    // 底色自带透明度(imagePreview.css 的 --pswp-bg):这里给满,PhotoSwipe 只在开关和下拉时把它往 0 渐变
    bgOpacity: 1,
    loop: false,
    escKey: false,
    wheelToZoom: true,
    // Over the app a click beside the picture closes it; in its own window that click is still inside the window.
    bgClickAction: ownWindow ? false : 'close',
    tapAction: 'close',
    // 桌面单击图不做事,双击见 wireViewer(PhotoSwipe 默认单击就缩放,双击会放大又缩回)
    imageClickAction: false,
    errorMsg,
    zoom: false,
    close: false,
    counter: false,
    arrowPrev: false,
    arrowNext: false,
    preloaderDelay: PRELOADER_DELAY_MS,
    paddingFn: () => {
      const gallery = view.document.querySelector('[data-gallery] .gg-image-viewer__gallery')?.getBoundingClientRect()
      if (mobile) {
        const padding = readSafeAreaPadding()
        return { ...padding, bottom: Math.max(padding.bottom, gallery?.height ?? 0) }
      }
      const side = sideFor(request.items.length)
      return { top: VIEWER_BAR_HEIGHT, bottom: 0, left: side, right: side + (gallery?.width ?? 0) }
    },
    getViewportSizeFn: () => ({ x: view.document.documentElement.clientWidth, y: view.innerHeight - viewerTop(view) }),
    initialZoomLevel: zoomOption('initial'),
    secondaryZoomLevel: zoomOption('secondary'),
    maxZoomLevel: zoomOption('max'),
  }
}

function wireViewer(pswp: PhotoSwipe, view: ViewerWindow, mobile: boolean, dialogLabel: string, redraw: () => void, onFileError: (error: unknown) => void): void {
  bindImageRotation(pswp)
  if (!mobile) pswp.on('zoomLevelsUpdate', ({ zoomLevels }) => { zoomLevels.min = Math.min(zoomLevels.min, zoomLevels.fit * 0.5) })
  // Every image opens whole: no ratio carries over to the next one (documents still keep theirs). A zoom to read by shows
  // its ratio for a moment (zoom B); the opening and a double click's peek do not.
  pswp.on('beforeZoomTo', ({ destZoomLevel }) => {
    const levels = pswp.currSlide?.zoomLevels
    if (!levels || !pswp.element || !pswp.opener.isOpen || destZoomLevel === levels.secondary) return
    showZoomRatio(pswp.element, clampZoom(destZoomLevel, levels.min, levels.max) / levels.initial)
  })
  // Zoom keys and menu commands (Cmd + / - / 0) step from what is shown.
  pswp.on('afterInit', () => {
    if (!pswp.element) return
    pswp.on('destroy', bindFileZoom(pswp.element, command => zoomImageForCommand(pswp, command, 0)))
  })
  // 缩略图打开的那几张:翻到哪张,取哪张的原图,换上(取不到就留着缩略图;item.full 自己记着结果,不重复下)。
  // 打开动画期间不换:它从缩略图的状态飞向这张幻灯片,换图会改掉它的起点和终点。
  // Its neighbours (`current` false) are filled while off screen, so paging to one slides in its final pixels: an original
  // this device already has (swapped in under the eye, it flashes), else the thumbnail of an item that opened without
  // one. Never a download of an original nobody looks at; what fails there is said once it is the one looked at.
  const upgrade = (index: number, current = true) => {
    if (!pswp.opener.isOpen) return
    const slides = pswp.options.dataSource
    const data = (Array.isArray(slides) ? slides[index] : undefined) as ViewerSlide | undefined
    if (!data || (!data.item.preview && !data.item.full) || data.upgraded || (!current && data.warmed)) return
    if (current) data.upgraded = true
    else data.warmed = true
    const progress: FileProgress = (done, total, stalled) => {
      if (pswp.isDestroying || !pswp.isOpen) return
      data.fraction = total > 0 && done < total ? done / total : undefined
      data.stalled = stalled === true
      if (index === pswp.currIndex) redraw()
    }
    const replace = (url: string) => {
      if (pswp.isDestroying || !pswp.isOpen || data.src === url) return
      data.src = url
      data.item.url = url
      // Refreshing a slide destroys its zoom/pan. Only the existing image's bytes changed.
      pswp.contentLoader.getContentByIndex(index)?.loadImage(false)
    }
    void (async () => {
      if (!current) {
        const kept = await data.item.kept?.()
        if (kept) return replace(data.original = kept)
        // Looked at meanwhile: that read owns the slide.
        if (data.upgraded || !data.item.preview || !data.item.full) return
      }
      if (data.item.preview && !data.original) {
        try { replace(await data.item.preview(progress)) }
        catch (error) {
          if (!data.item.full) throw error
          log.warn({ error: String(error) }, 'image preview unavailable')
        }
        if (pswp.isDestroying || !pswp.isOpen) return
      }
      if (current && data.item.full) replace(data.original = await data.item.full(progress))
    })().catch(async (error: unknown) => {
      if (!current || pswp.isDestroying || !pswp.isOpen) return
      log.warn({ error: String(error) }, 'image bytes unavailable')
      // An image laid out by no pixels yet (@@@thumb-is-not-the-size) says so; one over its thumbnail keeps it. Both can read again.
      if (!data.src || !data.sizeKnown) {
        const content = pswp.contentLoader.getContentByIndex(index)
        if (content) { content.state = 'error'; content.displayError() }
      }
      // A used-up transfer allowance (`@@@transfer-full`) is said beside the image, with no "Read again" into the same refusal.
      const full = transferBudgetText(error)
      if (full) { data.retry = undefined; data.why = full; if (index === pswp.currIndex) redraw(); return }
      data.retry = () => {
        data.retry = undefined
        data.why = undefined
        data.upgraded = false
        data.fraction = undefined
        data.stalled = false
        pswp.refreshSlideContent(index)
        upgrade(index)
        redraw()
      }
      if (index !== pswp.currIndex) return
      redraw()
      // Why it cannot read (the machine that keeps it is off, or needs an update) stays beside "Read again", not only a toast.
      const retry = data.retry
      const target = data.item.resource?.target
      const holder = target?.kind === 'file' ? await unreadableHolder(target.itemId).catch((cause: unknown) => {
        log.warn({ error: String(cause) }, 'image holder check failed')
        return null
      }) : null
      // The same slide may already have succeeded or offered a different retry while the holder was being checked.
      if (data.retry !== retry || pswp.isDestroying || !pswp.isOpen || index !== pswp.currIndex) return
      if (holder) { data.why = holderText(holder); redraw() }
      else onFileError(error)
    })
  }
  const upgradeAround = () => {
    upgrade(pswp.currIndex)
    upgrade(pswp.currIndex - 1, false)
    upgrade(pswp.currIndex + 1, false)
  }
  pswp.on('openingAnimationEnd', upgradeAround)
  pswp.on('change', upgradeAround)
  // A slide with no pixels yet (its bytes are being read) is not loaded: an <img> without a source is drawn broken.
  // @@@unsized-first-frame: hide the image until loadComplete sets its real box, so it never flashes at viewport size.
  pswp.on('contentLoadImage', (event) => {
    const { content } = event
    if (!(content.data as ViewerSlide).sizeKnown && content.element) content.element.style.visibility = 'hidden'
    if (!content.data.src) event.preventDefault()
  })
  // Nor is a placeholder box drawn for it: until its pixels come, the slide is the viewer's own background.
  pswp.addFilter('useContentPlaceholder', (use, content) => use && Boolean(content.data.src || content.data.msrc))
  // 几何只定一次:尺寸已知(文件记录或打开前解码好的原图)就从不改;未知的,第一份像素到了按它定。之后换源只换像素
  pswp.on('loadComplete', ({ content, isError }) => {
    const data = content.data as ViewerSlide
    const img = content.element
    if (content.index === pswp.currIndex) redraw()
    if (data.sizeKnown || pswp.isDestroying || isError || !(img instanceof view.HTMLImageElement)) return
    // @@@thumb-is-not-the-size - a thumbnail's pixels are smaller than its original: laid out by them, the picture opened
    // at thumbnail size and stayed there once the original came. With an original to come and no recorded size, the
    // geometry waits for the original's own pixels.
    if (!data.item.size && data.item.full && data.src !== data.original) return
    // Shown from here on (@@@unsized-first-frame): in its real box set below, in this same task, or as it is when it has none.
    img.style.visibility = ''
    if (!img.naturalWidth || !img.naturalHeight) return
    const size = data.item.size ?? { width: img.naturalWidth, height: img.naturalHeight }
    data.width = content.width = size.width
    data.height = content.height = size.height
    data.sizeKnown = true
    const slide = content.slide
    if (!slide) return
    slide.width = content.width
    slide.height = content.height
    slide.calculateSize()
    slide.currentResolution = 0
    slide.zoomAndPanToInitial()
    slide.updateContentSize(true)
    slide.applyCurrentZoomPan()
  })

  // undefined = 没有起落位置,PhotoSwipe 退成淡入淡出(它自己的实现也这样返回,只是类型没写)
  pswp.addFilter('thumbBounds', (_bounds, itemData) => {
    const data = itemData as ViewerSlide
    const thumb = data.item.thumb
    const img = thumbnailImage(thumb)
    const box = data.item.thumbRect
    if ((!img && !box) || !data.sizeKnown) return undefined as unknown as Bounds
    const size = { width: data.width ?? 0, height: data.height ?? 0 }
    const rect = img ? img.getBoundingClientRect() : new DOMRect(box!.x, box!.y, box!.width, box!.height)
    const top = viewerTop(view)
    const inViewer = new DOMRect(rect.x, rect.y - top, rect.width, rect.height)
    return thumbBoundsFor(inViewer, img ? view.getComputedStyle(img).objectFit : 'cover', size, { width: view.innerWidth, height: view.innerHeight - top }) as Bounds
  })

  // Keep pageY relative to the viewer's root; init rewrites offset after updateScrollOffset, so align again at initialLayout.
  const alignPointerOffset = () => { pswp.offset.y = view.pageYOffset + viewerTop(view) }
  pswp.on('updateScrollOffset', alignPointerOffset)
  pswp.on('initialLayout', alignPointerOffset)

  const isLongSlide = (slide: NonNullable<PhotoSwipe['currSlide']>) =>
    Boolean(slide.width) && isLongImage(slide, { width: slide.panAreaSize.x, height: slide.panAreaSize.y })

  // Long images start at the top; wheel pans and Ctrl-wheel zooms.
  pswp.on('initialZoomPan', ({ slide }) => {
    if (isLongSlide(slide)) slide.pan.y = slide.bounds.min.y
  })
  // Follow the shared pinchZoom rate: 1:1 for pinch and 1.2× per Ctrl-wheel step.
  pswp.on('wheel', (event) => {
    const slide = pswp.currSlide
    const wheel = event.originalEvent
    if (!slide) return
    if (wheel.ctrlKey) {
      event.preventDefault()
      if (slide.isZoomable()) slide.zoomTo(pinchZoom(slide.currZoomLevel, wheel.deltaY, slide.zoomLevels.min, slide.zoomLevels.max), { x: wheel.clientX, y: wheel.clientY })
      return
    }
    if (!slide.isPannable() || !isLongSlide(slide)) return
    event.preventDefault()
    slide.panTo(slide.pan.x - wheel.deltaX, slide.pan.y - wheel.deltaY)
  })

  // Touch and pen share one action for the entire slide. Until the image has pixels it is backdrop, too.
  const hasPixels = (target: EventTarget | null) => target instanceof view.HTMLImageElement && target.naturalWidth > 0
  if (pswp.options.bgClickAction === false) {
    // PhotoSwipe defers a single tap to rule out a double tap. The same image can load in the meantime.
    const blankReleases = new WeakSet<PointerEvent>()
    pswp.on('pointerUp', ({ originalEvent }) => {
      if (!hasPixels(originalEvent.target)) blankReleases.add(originalEvent)
    })
    pswp.on('tapAction', event => {
      if (blankReleases.has(event.originalEvent)) event.preventDefault()
    })
  }
  pswp.on('imageClickAction', ({ originalEvent: { target } }) => {
    if (pswp.options.bgClickAction === 'close' && !hasPixels(target)) pswp.close()
  })

  // Native mouse double-click and the toolbar share the centred original-size/fit switch.
  pswp.on('bindEvents', () => {
    if (!pswp.element) throw new Error('PhotoSwipe bound its events without a root element')
    pswp.events.add(pswp.element, 'click', (event) => {
      const { detail, pointerType, target } = event as PointerEvent
      if (!pswp.opener.isOpen || detail !== 2 || pointerType !== 'mouse' || !(target instanceof view.Element && target.classList.contains('pswp__img'))) return
      toggleImageSize(pswp.currSlide, true)
    })
  })

  pswp.on('keydown', ({ originalEvent }) => {
    if (VIEWER_KEYS.has(originalEvent.key)) originalEvent.stopPropagation()
  })

  // slideActivate 不为打开时的第一张触发,所以按 change 标当前图
  const markCurrentImage = () => {
    pswp.element?.querySelectorAll(`[data-testid="${AUTOMATION_TEST_IDS.imagePreviewImage}"]`).forEach((el) => el.removeAttribute('data-testid'))
    pswp.currSlide?.content.element?.setAttribute('data-testid', AUTOMATION_TEST_IDS.imagePreviewImage)
  }
  pswp.on('change', markCurrentImage)
  pswp.on('afterInit', () => {
    const root = pswp.element
    if (!root) return
    root.setAttribute('data-testid', AUTOMATION_TEST_IDS.imagePreviewOverlay)
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-label', dialogLabel)
    markCurrentImage()
  })
}

type ViewerWindow = Window & typeof globalThis

function windowOf(element: Element): ViewerWindow {
  const view = element.ownerDocument.defaultView
  if (!view) throw new Error('image viewer element is not in a window')
  return view as ViewerWindow
}

/** Fit the picture within 85% of the available screen, centred on the opening window. */
function imageWindowSettings(item: ImageViewerItem | undefined, origin: ViewerWindow, fallback: string, sides: number) {
  const size = item?.size ?? decodedSizeOf(item?.thumb) ?? { width: 1040, height: 760 }
  const scale = Math.min(1, (origin.screen.availWidth * 0.85 - sides) / size.width, (origin.screen.availHeight * 0.85 - VIEWER_BAR_HEIGHT) / size.height)
  const width = Math.min(origin.screen.availWidth, Math.max(825, Math.round(size.width * scale) + sides))
  const height = Math.max(360, Math.round(size.height * scale) + VIEWER_BAR_HEIGHT)
  return {
    title: item?.file?.name || item?.alt || fallback,
    bounds: { width, height, left: Math.round(origin.screenX + (origin.outerWidth - width) / 2), top: Math.round(origin.screenY + (origin.outerHeight - height) / 2) },
  }
}

interface OpenViewer {
  pswp: PhotoSwipe
  root: HTMLElement
  items: ImageViewerItem[]
  index: number
}

function ViewerButton({ className, ...props }: ComponentProps<typeof IconButton>) {
  return <IconButton title={props['aria-label']} {...props} className={`gg-image-viewer__btn ${className ?? ''}`} size="lg" />
}

function imageFailureLine(error: unknown): string {
  return transferBudgetText(error) ?? safeFailureLine(String((error as { message?: unknown } | null | undefined)?.message ?? error))
}

function ViewerZoomControls({ pswp, mobile, paged }: { pswp: PhotoSwipe; mobile: boolean; paged: boolean }) {
  const { t } = useTranslation('main')
  const [isFit, setIsFit] = useState(true)
  useEffect(() => {
    const update = () => setIsFit(pswp.currSlide?.currZoomLevel === pswp.currSlide?.zoomLevels.initial)
    update()
    pswp.on('zoomPanUpdate', update)
    return () => pswp.off('zoomPanUpdate', update)
  }, [pswp])
  return <>
    {!mobile && <>{paged && <span className="gg-image-viewer__divider" />}
      <ViewerButton aria-label={t('shell.titlebar.items.zoomOut')} onClick={() => zoomImageForCommand(pswp, 'zoomOut', DUR_SLOW_MS)}><Minus /></ViewerButton>
      <ViewerButton aria-label={t('shell.titlebar.items.zoomIn')} onClick={() => zoomImageForCommand(pswp, 'zoomIn', DUR_SLOW_MS)}><Plus /></ViewerButton>
    </>}
    <ViewerButton aria-label={t(isFit ? 'shell.titlebar.items.actualSize' : 'shell.imagePreview.fit')} onClick={() => toggleImageSize(pswp.currSlide)}>{isFit ? <span className="gg-image-viewer__actual-size">1:1</span> : <Maximize2 />}</ViewerButton>
  </>
}

function MobileViewerMenu({ viewer, mobile, label }: { viewer: OpenViewer; mobile: boolean; label: string }) {
  const current = viewer.items[viewer.index]
  if (!mobile || !(current.quote || current.resource)) return null
  return <UiPortalContainerProvider value={viewer.root}>
    <MobileFileContextMenu label={label} className="gg-image-viewer__btn" />
  </UiPortalContainerProvider>
}

/** Sits where the page count does: an unsent photo opens alone. */
function OriginalChoice({ original }: Pick<ImageViewerItem, 'original'>) {
  const { t } = useTranslation('messaging')
  const [chosen, setChosen] = useState(!!original?.chosen)
  return original && <Button variant="ghost" className="gg-image-viewer__original" role="checkbox" aria-checked={chosen} data-testid="image-preview-original"
    onClick={() => { original.choose(!chosen); setChosen(!chosen) }}>
    <span aria-hidden>{chosen && <Check />}</span>{t('composer.originalPhotos')}
  </Button>
}

/** The same paging arrows beside the pictures, where the room `sideFor` keeps is. */
function ViewerEdgeArrows({ pswp, index, count }: { pswp: PhotoSwipe; index: number; count: number }) {
  const { t } = useTranslation('main')
  return count > 1 && <>
    <ViewerButton aria-label={t('shell.imagePreview.previous')} className="gg-image-viewer__edge" data-side="prev" disabled={!index} onClick={() => pswp.prev()}><ArrowLeft /></ViewerButton>
    <ViewerButton aria-label={t('shell.imagePreview.next')} className="gg-image-viewer__edge" data-side="next" disabled={index === count - 1} onClick={() => pswp.next()}><ArrowRight /></ViewerButton>
  </>
}

function ImageViewerChrome({ viewer, mobile, onEdit }: { viewer: OpenViewer; mobile: boolean; onEdit: () => void }) {
  const { t } = useTranslation('main')
  const { t: fileText } = useTranslation('messaging')
  const { toast } = useToast()
  const [copying, setCopying] = useState(false)
  const { pswp, items, index } = viewer
  const current = items[index]
  const [showGallery, setShowGallery] = useState(false)
  const ownWindow = viewer.root.hasAttribute('data-own-window')
  useLayoutEffect(() => {
    if (!showGallery) return
    const root = viewer.root
    const view = ownWindow ? root.ownerDocument.defaultView : null
    root.setAttribute('data-gallery', '')
    const width = view?.outerWidth ?? 0
    const panelWidth = root.querySelector('.gg-image-viewer__gallery')!.getBoundingClientRect().width
    const expanded = view ? Math.min(view.screen.availWidth, width + panelWidth) : width
    if (view && expanded > width) view.resizeTo(expanded, view.outerHeight)
    pswp.updateSize(true)
    return () => {
      root.removeAttribute('data-gallery')
      // A replacement request positions its own image window; only this live viewer owns the gallery width.
      if (view && !view.closed && pswp.isOpen && !pswp.isDestroying && expanded > width) view.resizeTo(width, view.outerHeight)
      if (pswp.isOpen && !pswp.isDestroying) pswp.updateSize(true)
    }
  }, [ownWindow, viewer.root, pswp, showGallery])
  const { copied, confirm } = useCopyConfirmation(current)

  const handleDownload = useCallback(async () => {
    try {
      if (current.fileSource) {
        await downloadAttachment(current.fileSource, downloadNameFor(current))
        return
      }
      const file = current.resource?.target
      const name = current.file?.name ?? current.alt ?? ''
      await keepFile(file?.kind === 'file' ? [{ ref: { item_id: file.itemId }, name, actor: fileReader() }] : [], (leave) => saveWithFeedback(file?.kind === 'file' ? `item:${file.itemId}` : current.url, name, leave, async task => {
        const blob = await fetchBlob(current.full ? await current.full() : current.url)
        return task.save(blob, downloadNameFor(current, blob.type))
      }))
    } catch (error) {
      rendererLogger('chat/file-open').error({ error }, 'image download failed')
      toast(t('shell.imagePreview.downloadFailed'), 'error', imageFailureLine(error))
    }
  }, [current, t, toast])

  const handleCopy = useCallback(async () => {
    if (copying) return
    if (!canWriteImageToClipboard()) {
      toast(t('shell.imagePreview.copyUnsupported'), 'error')
      return
    }
    setCopying(true)
    try {
      // blob-first(#1892):先 await 拿到 Blob 再写剪贴板
      await writeImageBlobToClipboard(await fetchBlob(current.full ? await current.full() : current.url))
      if (mobile || ownWindow) confirm()
      else toast(t('shell.imagePreview.copied'), 'success')
    } catch (error) {
      toast(t('shell.imagePreview.copyFailed'), 'error', imageFailureLine(error))
    } finally {
      setCopying(false)
    }
  }, [copying, current, t, toast, mobile, ownWindow, confirm])

  useEffect(() => {
    if (!ownWindow) return
    const view = windowOf(viewer.root)
    const doc = view.document
    const wantsImage = (event: Event) => {
      if (!event.isTrusted || event.defaultPrevented || !pswp.isOpen || pswp.isDestroying || viewer.root.hasAttribute('data-annotating')) return false
      const field = doc.activeElement
      if (field instanceof view.HTMLElement && (field.isContentEditable || field.matches('input,textarea,select'))) return false
      return doc.getSelection()?.isCollapsed !== false
    }
    // Use the native Copy command (which the macOS Edit menu can take before renderer keydown). Chromium consults
    // beforecopy to enable it without a selection. Leave text selections to the browser and image bytes to the toolbar.
    const beforeCopy = (event: Event) => { if (wantsImage(event)) event.preventDefault() }
    const copy = (event: Event) => { if (wantsImage(event)) void handleCopy() }
    doc.addEventListener('beforecopy', beforeCopy)
    doc.addEventListener('copy', copy)
    return () => {
      doc.removeEventListener('beforecopy', beforeCopy)
      doc.removeEventListener('copy', copy)
    }
  }, [ownWindow, viewer.root, pswp, handleCopy])

  const readStatus = () => {
    const slide = pswp.currSlide
    if (!slide) return null
    const data = slide.data as ViewerSlide
    const reading = data.item === current && !slide.content.isError()
      && (slide.content.state !== 'loaded' || (current.full && data.src !== data.original))
    // A why with no retry is final (a used-up transfer allowance, `@@@transfer-full`): said in place of "Reading file…".
    const final = !data.retry && data.why !== undefined
    if (!data.retry && !final && !reading) return null
    return <div key={index} className="gg-image-viewer__read" data-failed={slide.content.isError() || undefined} data-preview={data.msrc && !data.fraction && !data.retry && !final ? true : undefined} role="status">
      {data.retry ? <>{data.why}<Button size="sm" onClick={data.retry}>{fileText('chatArea.filePreview.readAgain')}</Button></> : final ? data.why : <>
        {fileText(data.stalled ? 'chatArea.filePreview.stalled' : 'chatArea.filePreview.loading')}
        {data.fraction !== undefined && <progress className="gg-progress" max={1} value={data.fraction} />}
      </>}
    </div>
  }
  const close = <ViewerButton aria-label={t('shell.imagePreview.close')} data-testid={AUTOMATION_TEST_IDS.imagePreviewClose} onClick={() => pswp.close()}>
    {mobile ? <ChevronLeft /> : <X />}
  </ViewerButton>
  const counter = items.length > 1 && <span className="gg-image-viewer__counter">{index + 1} / {items.length}</span>
  return (
    <div className="gg-image-viewer__chrome pswp__hide-on-close" data-mobile={mobile || undefined}>
      <div className="gg-image-viewer__bar" role="toolbar" aria-label={t('shell.imagePreview.dialog')}>
        {mobile ? close : items.length > 1 && <>
          <ViewerButton aria-label={t('shell.imagePreview.previous')} data-testid={AUTOMATION_TEST_IDS.imagePreviewPrev} disabled={!index} onClick={() => pswp.prev()}><ArrowLeft /></ViewerButton>
          <ViewerButton aria-label={t('shell.imagePreview.next')} data-testid={AUTOMATION_TEST_IDS.imagePreviewNext} disabled={index === items.length - 1} onClick={() => pswp.next()}><ArrowRight /></ViewerButton>
        </>}
        {items.length > 1 && <ViewerButton aria-label={t('shell.imagePreview.thumbnails')} aria-expanded={showGallery} on={showGallery} onClick={() => setShowGallery(!showGallery)}><LayoutGrid /></ViewerButton>}
        <ViewerZoomControls pswp={pswp} mobile={mobile} paged={items.length > 1} />
        <span className="gg-image-viewer__divider" />
        <ViewerButton aria-label={t('shell.imagePreview.rotate')} disabled={!canRotateViewedImage(pswp.currSlide)} onClick={() => rotateViewedImage(pswp)}>{mobile ? <PhoneImageRotateLeft /> : <RotateCcw />}</ViewerButton>
        <ViewerButton aria-label={t('imageAnnotate.edit')} data-testid="image-preview-edit" onClick={onEdit}><Pencil /></ViewerButton>
        <span className="gg-image-viewer__divider" />
        <ViewerButton aria-label={t('shell.imagePreview.download')} className={ownWindow ? 'gg-image-viewer__save' : undefined} data-testid={AUTOMATION_TEST_IDS.imagePreviewDownload} onClick={() => void handleDownload()}><Download /></ViewerButton>
        <ViewerButton className={ownWindow ? 'gg-image-viewer__copy' : undefined} aria-label={t(copied ? 'shell.imagePreview.copied' : 'shell.imagePreview.copy')} data-testid={AUTOMATION_TEST_IDS.imagePreviewCopy} onClick={() => void handleCopy()}>
          {copied ? <Check /> : <Copy />}
        </ViewerButton>
        <output aria-live="polite" className="sr-only">{copied ? t('shell.imagePreview.copied') : ''}</output>
        <MobileViewerMenu viewer={viewer} mobile={mobile} label={t('shell.imagePreview.more')} />
        {!mobile && <><div className="gg-image-viewer__spacer" />{counter}
          {ownWindow && <UiPortalContainerProvider value={viewer.root}>
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger render={<IconButton aria-label={t('shell.imagePreview.more')} title={t('shell.imagePreview.more')} className="gg-image-viewer__btn gg-image-viewer__more"><MoreHorizontal /></IconButton>} />
              <DropdownMenu.Content zIndex="var(--z-overlay)">
                <DesktopFileMenu source={current.fileSource} items={[
                  { key: 'copy', icon: Copy, label: t('shell.imagePreview.copy'), onSelect: () => void handleCopy() },
                  { key: 'download', icon: Download, label: t('shell.imagePreview.download'), onSelect: () => void handleDownload() },
                ]} />
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </UiPortalContainerProvider>}
          {close}</>}
      </div>
      {!mobile && <ViewerEdgeArrows pswp={pswp} index={index} count={items.length} />}
      {readStatus()}
      <OriginalChoice key={`original-${index}`} original={current.original} />
      {mobile && !showGallery && counter}
      {showGallery && <div className="gg-image-viewer__gallery" aria-label={t('shell.imagePreview.thumbnails')}>
        {items.map((item, i) => {
          const thumb = thumbnailImage(item.thumb)
          const src = thumb?.currentSrc || thumb?.src || item.url
          return <Button variant="ghost" key={i} aria-label={item.file?.name || item.alt || String(i + 1)} aria-current={i === index ? 'true' : undefined} onClick={() => pswp.goTo(i)}>
            {src ? <img src={src} alt="" loading="lazy" /> : i + 1}
          </Button>
        })}
      </div>}
    </div>
  )
}

export function ImagePreviewProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation('main')
  const mobile = useMobileShell()
  const { toast } = useToast()
  const [viewer, setViewer] = useState<OpenViewer | null>(null)
  const [editing, setEditing] = useState<ImageViewerItem | null>(null)
  const annotating = editing !== null
  useLayoutEffect(() => annotating ? commandRegistry.pauseShortcuts() : undefined, [annotating])
  // 宿主只登记一次,打开时读最新的形态与文案
  const latest = useRef({ t, mobile, toast })
  latest.current = { t, mobile, toast }

  useEffect(() => {
    let active: PhotoSwipe | null = null
    // @@@one-viewer — drop repeated overlay opens while PhotoSwipe imports or animates (when destroy is ignored).
    let holding = false
    let disposed = false
    // @@@image-window — desktop reuses one pop-out window through the session bridge. Phone and web use overlays.
    let windowed: { close: () => Promise<void> } | null = null
    const unregister = registerImageViewerHost((request) => {
      const openWindow = latest.current.mobile ? undefined : readSessionpageViewRequestBridge()?.openImageWindow
      if (holding && !(openWindow && active)) return request.items.forEach(item => item.release?.())
      holding = true
      // Return focus to the opener, in the thumbnail's window or the current request window.
      const item = Number.isInteger(request.index) ? request.items.at(request.index) : undefined
      const origin = windowOf(item?.thumb ?? requestDocument().documentElement)
      const { activeElement, body } = origin.document
      const focused = activeElement instanceof origin.HTMLElement && activeElement !== body ? activeElement : null
      const ownWindow = openWindow?.({ ...imageWindowSettings(item, origin, latest.current.t('shell.imagePreview.dialog'), 2 * sideFor(request.items.length)),
        onClosed: () => active?.destroy() }) ?? null
      Promise.all([import('photoswipe'), ownWindow])
        .then(([{ default: PhotoSwipeCtor }, handle]) => {
          if (disposed) return void handle?.close()
          const view = handle ? (handle.win as ViewerWindow) : origin
          // The window already showed a picture: that viewer goes, the window stays (it is this one's now).
          windowed = handle
          active?.destroy()
          const { t: translate, mobile: isMobile } = latest.current
          const pswp = new PhotoSwipeCtor(viewerOptions(request, view, isMobile, translate('shell.imagePreview.loadFailed'), handle !== null))
          if (handle) {
            // @@@aux-window-closing: hide the window before taking down the viewer (Esc or ×).
            const closeViewer = pswp.close.bind(pswp)
            pswp.close = () => {
              if (windowed !== handle) return closeViewer()
              windowed = null
              void handle.close().finally(closeViewer)
            }
            // Drawn once the current picture has its pixels: the hidden window shows then.
            pswp.on('loadComplete', (event) => { if (event.slide === pswp.currSlide) handle.drawn() })
          }
          if (usesPhoneFlight(isMobile, request.items[request.index])) wirePhoneFlight(pswp, request.items, request.index)
          wireViewer(pswp, view, isMobile, translate('shell.imagePreview.dialog'), () => {
            setViewer(open => open?.pswp === pswp ? { ...open } : open)
          }, (error) => {
            const { t, toast } = latest.current
            toast(t('shell.imagePreview.loadFailed'), 'error', messageForUser(error))
          })
          let unbindMenu: (() => void) | undefined
          const bindMenu = () => {
            unbindMenu?.()
            const { quote, resource } = request.items[pswp.currIndex] ?? {}
            unbindMenu = (quote || resource) && pswp.element ? bindFileViewerMenu(pswp.element, () => ({ resource, quote: () => {
              pswp.close()
              if (quote) return quote()
              if (resource?.target.kind === 'file') return quoteChatFile(resource.target.itemId, null)
              throw new Error('This image has no file reference to quote')
            } }), (error) => {
              log.error({ error: String(error) }, 'image citation failed')
              latest.current.toast(String(error), 'error')
            }) : undefined
          }
          pswp.on('change', () => {
            bindMenu()
            setViewer((open) => (open?.pswp === pswp ? { ...open, index: pswp.currIndex } : open))
          })
          let releaseSystemChrome = () => {}
          pswp.on('destroy', () => {
            releaseSystemChrome()
            unbindMenu?.()
            request.items.forEach(item => item.release?.())
            // A viewer replaced in the window is taken down after its close (a timer later), when the newer one already
            // shows: what is shared goes only if it is still this viewer's. ❌ Forgetting the newer one: the next picture does
            // not replace it, and two viewers' focus traps hand focus to each other for ever (the window's renderer hangs).
            const current = active === pswp
            if (current) {
              active = null
              holding = false
            }
            // Closed in its window (Esc or ×): the window goes too; replaced: the window stays.
            if (handle && windowed === handle) {
              windowed = null
              void handle.close()
            }
            setViewer((open) => (open?.pswp === pswp ? null : open))
            setEditing((item) => (item && request.items.includes(item) ? null : item))
            if (current && focused?.isConnected) focused.focus({ preventScroll: true })
          })
          active = pswp
          holding = true
          pswp.init()
          if (!pswp.element) throw new Error('PhotoSwipe did not create its root element')
          // In its own window the viewer is the window: its top bar is where the window is dragged (imagePreview.css).
          pswp.element.style.setProperty('--gg-image-viewer-bar-height', `${VIEWER_BAR_HEIGHT}px`)
          if (handle) pswp.element.dataset.ownWindow = ''
          else pswp.on('destroy', holdOpenLayer(pswp.element.ownerDocument, 'scrim'))
          if (isMobile && !handle) pswp.element.dataset.phoneImageViewer = ''
          releaseSystemChrome = holdIOSImageViewerChrome()
          bindMenu()
          setViewer({ pswp, root: pswp.element, items: request.items, index: pswp.currIndex })
        })
        .catch((error: unknown) => {
          holding = active !== null
          log.error({ error: String(error), count: request.items.length }, 'failed to open image viewer')
          latest.current.toast(latest.current.t('shell.imagePreview.openFailed'), 'error', messageForUser(error))
        })
    })
    return () => {
      disposed = true
      unregister()
      active?.destroy()
      void windowed?.close()
    }
  }, [])

  const openPswp = viewer?.pswp
  const viewerPicture = useCallback(() => {
    const rect = openPswp?.currSlide?.content.element?.getBoundingClientRect(), view = openPswp?.element?.getBoundingClientRect()
    // Whole = nothing of the picture lies outside the viewer (half a pixel for subpixel layout).
    return rect && view ? { rect, whole: rect.left >= view.left - .5 && rect.top >= view.top - .5 && rect.right <= view.right + .5 && rect.bottom <= view.bottom + .5 } : undefined
  }, [openPswp])
  // 开着的查看器与 Sheet 同进一个栈:返回键 / Esc 只归栈顶,MainLayout 见 isSheetOpen() 就不动下面的页面
  const isTopLayer = useBackLayer(openPswp ? () => editing ? setEditing(null) : openPswp.close() : undefined)
  useEffect(() => {
    if (!viewer || !editing) return
    const previous = viewer.pswp.options.arrowKeys
    const label = viewer.root.getAttribute('aria-label')
    viewer.pswp.options.arrowKeys = false
    viewer.root.dataset.annotating = 'true'
    viewer.root.setAttribute('aria-label', t('imageAnnotate.title'))
    return () => {
      viewer.pswp.options.arrowKeys = previous
      delete viewer.root.dataset.annotating
      if (label) viewer.root.setAttribute('aria-label', label)
      viewer.root.focus()
    }
  }, [viewer, editing, t])
  // @@@viewer-window: capture keys in the window that owns the viewer before its page or tabs handle them.
  useEffect(() => {
    if (!viewer) return
    const view = windowOf(viewer.root)
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || !isTopLayer() || viewer.root.querySelector('[role="menu"]')) return
      const target = event.target
      const input = target instanceof view.HTMLElement && target.closest('input,textarea,[contenteditable="true"]') ? target : null
      const close = event.key === 'Escape' || matchesKeyboardEvent(event, 'Mod+W', readRendererPlatform() === 'mac' ? 'mac' : 'windows')
      const edit = !editing && !input && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'e'
      if (!close && !edit) return
      event.stopPropagation()
      event.preventDefault()
      if (!close) setEditing(viewer.items[viewer.index])
      else if (editing && input) {
        input.blur()
        viewer.root.querySelector<HTMLElement>('.ia-editor')?.focus()
      } else if (editing) setEditing(null)
      else viewer.pswp.close()
    }
    view.addEventListener('keydown', handleKey, true)
    return () => view.removeEventListener('keydown', handleKey, true)
  }, [viewer, editing, isTopLayer])

  // @@@edit-no-flash — keep the viewer while the editor loads and the picture beneath its delayed loading indicator.
  const chrome = viewer ? <ImageViewerChrome viewer={viewer} mobile={mobile} onEdit={() => setEditing(viewer.items[viewer.index])} /> : null
  return (
    <>
      {children}
      {viewer ? createPortal(editing ? <Suspense fallback={chrome}>
        <UiPortalContainerProvider value={viewer.root}><AnnotateEditor item={editing} viewerPicture={viewerPicture} mobile={mobile} onCancel={() => setEditing(null)} onDone={() => viewer.pswp.close()} /></UiPortalContainerProvider>
      </Suspense> : chrome, viewer.root) : null}
    </>
  )
}
