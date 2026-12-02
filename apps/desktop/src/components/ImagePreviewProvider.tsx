import { holdIOSImageViewerChrome } from '../platform/capacitorShellChrome'
import { messageForUser } from '@/lib/userFacingError';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { FileProgress } from '@gugu/core/shared/fileResolver'
import type PhotoSwipe from 'photoswipe'
import type { Bounds, PhotoSwipeOptions, SlideData } from 'photoswipe'
import 'photoswipe/style.css'
import './imagePreview.css'
import { X, Download, Copy, Check, ChevronLeft, ChevronRight, Pencil } from '@/lib/icons'
import { useCopyConfirmation } from '@/hooks/useCopyConfirmation'
import { DUR_SLOW_MS, EASE } from '@/styles/motion'
import { useToast } from './toastContext'
import { useBackLayer } from './ui/sheetStack'
import { IconButton } from './ui/IconButton'
import { Button } from './ui/Button'
import { bindFileViewerMenu } from './preview/file-viewer-menu'
import { quoteChatFile } from './preview/quote-preview-file'
import { AUTOMATION_TEST_IDS } from '../lib/automationDom'
import { fetchBlob, downloadBlob } from '../lib/download'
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
import { bindFileZoom, showZoomRatio, zoomForCommand } from './preview/file-content-zoom'
import { pinchZoom } from '@/session/shared/preview/pinch-zoom'
import { usesPhoneFlight, wirePhoneFlight } from './preview/image-viewer-phone-flight'
import {
  decodedSizeOf,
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
const PRELOADER_DELAY_MS = 300
/**
 * 查看器的根铺在 Windows 标题栏行下面(tokens.css @@@window-layer),而 PhotoSwipe 默认把整个窗口当视口、
 * 指针与缩略图都按窗口坐标算。它的三处几何都要换成「根的盒子」:视口高度、指针偏移、起落位置。
 * 行高读查看器所在那个文档的 --window-titlebar-height(主窗:main.tsx 按平台写;单独成窗的窗没有这一行,是 0)。
 */
const viewerTop = (view: ViewerWindow) => parseFloat(view.getComputedStyle(view.document.body).getPropertyValue('--window-titlebar-height')) || 0

async function fetchImageAsPngBlob(url: string): Promise<Blob> {
  const blob = await fetchBlob(url)
  if (blob.type === 'image/png') return blob
  return new Promise<Blob>((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const objectUrl = URL.createObjectURL(blob)
    const settle = (fn: () => void) => {
      URL.revokeObjectURL(objectUrl)
      fn()
    }
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas getContext failed')
        ctx.drawImage(img, 0, 0)
        canvas.toBlob((b) => {
          if (b) settle(() => resolve(b))
          else settle(() => reject(new Error('canvas toBlob failed')))
        }, 'image/png')
      } catch (err) {
        // onload 里抛出的异常不会传给 Promise executor,不显式 reject 调用方会永远挂起
        settle(() => reject(err))
      }
    }
    img.onerror = () => settle(() => reject(new Error('image load failed')))
    img.src = objectUrl
  })
}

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
function readSafeAreaInsets(): { top: number; bottom: number } {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)'
  document.body.append(probe)
  const style = getComputedStyle(probe)
  const insets = { top: parseFloat(style.paddingTop) || 0, bottom: parseFloat(style.paddingBottom) || 0 }
  probe.remove()
  return insets
}

function zoomOption(pick: 'initial' | 'secondary' | 'max'): PhotoSwipeOptions['initialZoomLevel'] {
  return ({ elementSize, panAreaSize, fit }) => {
    if (!elementSize || !panAreaSize) throw new Error('PhotoSwipe asked for zoom levels before measuring the slide')
    return zoomLevelsFor({ width: elementSize.x, height: elementSize.y }, { width: panAreaSize.x, height: panAreaSize.y }, fit)[pick]
  }
}

function viewerOptions(request: ImageViewerRequest, view: ViewerWindow, mobile: boolean, errorMsg: string, ownWindow: boolean): PhotoSwipeOptions {
  const safeArea = mobile ? readSafeAreaInsets() : null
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
    padding: safeArea ? { top: safeArea.top, bottom: safeArea.bottom, left: 0, right: 0 } : { top: 64, bottom: 48, left: 16, right: 16 },
    getViewportSizeFn: () => ({ x: view.document.documentElement.clientWidth, y: view.innerHeight - viewerTop(view) }),
    initialZoomLevel: zoomOption('initial'),
    secondaryZoomLevel: zoomOption('secondary'),
    maxZoomLevel: zoomOption('max'),
  }
}

function wireViewer(pswp: PhotoSwipe, view: ViewerWindow, dialogLabel: string, redraw: () => void, onFileError: (item: ImageViewerItem, error: unknown) => Promise<string | null>): void {
  // Every image opens whole: no ratio carries over to the next one (documents still keep theirs). A zoom to read by shows
  // its ratio for a moment (zoom B); the opening and a double click's peek do not.
  pswp.on('beforeZoomTo', ({ destZoomLevel }) => {
    const levels = pswp.currSlide?.zoomLevels
    if (!levels || !pswp.element || !pswp.opener.isOpen || destZoomLevel === levels.secondary) return
    showZoomRatio(pswp.element, Math.min(levels.max, destZoomLevel) / levels.initial)
  })
  // Zoom keys and menu commands (Cmd + / - / 0) step from what is shown.
  pswp.on('afterInit', () => {
    if (!pswp.element) return
    const offCommand = bindFileZoom(pswp.element, command => {
      const slide = pswp.currSlide
      if (!slide) return
      const { initial } = slide.zoomLevels
      slide.zoomTo(initial * Math.max(1, zoomForCommand(slide.currZoomLevel / initial, command)), undefined, 0)
    })
    pswp.on('destroy', offCommand)
  })
  // 缩略图打开的那几张:翻到哪张,取哪张的原图,换上(取不到就留着缩略图;item.full 自己记着结果,不重复下)。
  // 打开动画期间不换:它从缩略图的状态飞向这张幻灯片,换图会改掉它的起点和终点。
  // Its neighbours are warmed with their thumbnails only (`current` false), so paging to one shows pixels at once, never
  // an original nobody looks at (an item whose only bytes are its original is not warmed); what fails there is said once
  // it is the one looked at.
  const upgrade = (index: number, current = true) => {
    if (!pswp.opener.isOpen) return
    const slides = pswp.options.dataSource
    const data = (Array.isArray(slides) ? slides[index] : undefined) as ViewerSlide | undefined
    if (!data || (!data.item.preview && !data.item.full) || data.upgraded || (!current && (data.warmed || !data.item.preview || !data.item.full))) return
    if (current) data.upgraded = true
    else data.warmed = true
    const progress: FileProgress = (done, total, stalled) => {
      if (pswp.isDestroying || !pswp.isOpen) return
      data.fraction = total > 0 && done < total ? done / total : undefined
      data.stalled = stalled === true
      if (index === pswp.currIndex) redraw()
    }
    const replace = (url: string) => {
      if (pswp.isDestroying || !pswp.isOpen) return
      if (data.src === url) return
      data.src = url
      data.item.url = url
      // Refreshing a slide destroys its zoom/pan. Only the existing image's bytes changed.
      pswp.contentLoader.getContentByIndex(index)?.loadImage(false)
    }
    void (async () => {
      if (data.item.preview) {
        try { replace(await data.item.preview(progress)) }
        catch (error) {
          if (!data.item.full) throw error
          log.warn({ error: String(error) }, 'image preview unavailable')
        }
        if (pswp.isDestroying || !pswp.isOpen) return
      }
      if (current && data.item.full) replace(data.original = await data.item.full(progress))
    })().catch((error: unknown) => {
      if (!current || pswp.isDestroying || !pswp.isOpen) return
      log.warn({ error: String(error) }, 'image bytes unavailable')
      // An image laid out by no pixels yet (@@@thumb-is-not-the-size) says so; one over its thumbnail keeps it. Both can read again.
      if (!data.src || !data.sizeKnown) {
        const content = pswp.contentLoader.getContentByIndex(index)
        if (content) { content.state = 'error'; content.displayError() }
      }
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
      void onFileError(data.item, error).then((why) => { if (why && data.retry) { data.why = why; redraw() } })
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
  // @@@unsized-first-frame - PhotoSwipe puts the current slide's <img> on screen before it loads, in the placeholder box
  // (the whole viewport when the size is unknown): its first pixels would paint stretched to that box until `loadComplete`
  // below sets the real one. Such an image stays invisible until then.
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
    const img = thumb?.tagName === 'CANVAS' || thumb?.tagName === 'IMG' ? thumb : thumb?.querySelector('img')
    const box = data.item.thumbRect
    if ((!img && !box) || !data.sizeKnown) return undefined as unknown as Bounds
    const size = { width: data.width ?? 0, height: data.height ?? 0 }
    const rect = img ? img.getBoundingClientRect() : new DOMRect(box!.x, box!.y, box!.width, box!.height)
    const top = viewerTop(view)
    const inViewer = new DOMRect(rect.x, rect.y - top, rect.width, rect.height)
    return thumbBoundsFor(inViewer, img ? view.getComputedStyle(img).objectFit : 'cover', size, { width: view.innerWidth, height: view.innerHeight - top }) as Bounds
  })

  // 指针点 = pageY - offset.y:根下移了,offset 也跟着下移。PhotoSwipe 的 init 在派发 updateScrollOffset 之后
  // 又直写了一次 offset.y(不派发),所以在紧跟着的 initialLayout 里再对齐一次。
  const alignPointerOffset = () => { pswp.offset.y = view.pageYOffset + viewerTop(view) }
  pswp.on('updateScrollOffset', alignPointerOffset)
  pswp.on('initialLayout', alignPointerOffset)

  const isLongSlide = (slide: NonNullable<PhotoSwipe['currSlide']>) =>
    Boolean(slide.width) && isLongImage(slide, { width: slide.panAreaSize.x, height: slide.panAreaSize.y })

  // 长图从顶端开始读;桌面滚轮在长图上是往下读,按住 ctrl(触控板捏合)才缩放
  pswp.on('initialZoomPan', ({ slide }) => {
    if (isLongSlide(slide)) slide.pan.y = slide.bounds.min.y
  })
  // A pinch (ctrl wheel) follows the fingers 1:1 and a Ctrl+wheel notch is one 1.2× step, as every other view's pinch
  // (`pinchZoom`). PhotoSwipe's own rate (2^(-deltaY·0.002)) is a seventh of that: a pinch barely moved the picture.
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

  // 还没有像素的「图」(在下载的 img、空白占位)只是背景:PhotoSwipe 按 class 把它们算成点在图上,点了没反应
  pswp.on('imageClickAction', ({ originalEvent: { target } }) => {
    if (!(target instanceof view.HTMLImageElement && target.naturalWidth)) pswp.close()
  })

  // 鼠标双击缩放到光标处,连击归系统设置;手机的双击是 PhotoSwipe 自己的 doubleTap,这里不再算一次
  pswp.on('bindEvents', () => {
    if (!pswp.element) throw new Error('PhotoSwipe bound its events without a root element')
    pswp.events.add(pswp.element, 'click', (event) => {
      const { detail, pointerType, pageX, pageY, target } = event as PointerEvent
      if (!pswp.opener.isOpen || detail !== 2 || pointerType !== 'mouse' || !(target instanceof view.Element && target.classList.contains('pswp__img'))) return
      pswp.currSlide?.toggleZoom({ x: pageX - pswp.offset.x, y: pageY - pswp.offset.y })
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
    root.classList.add('window-no-drag-region')
    markCurrentImage()
  })
}

type ViewerWindow = Window & typeof globalThis

function windowOf(element: Element): ViewerWindow {
  const view = element.ownerDocument.defaultView
  if (!view) throw new Error('image viewer element is not in a window')
  return view as ViewerWindow
}

/**
 * @@@viewer-window - the viewer opens in the window the picture was asked for (aux-layers: the window a request came from).
 * A pop-out window (aux-window-host) is drawn by this same renderer; a viewer in the main window's body is behind it, and
 * nothing happens where the person clicked. The thumbnail says which window; without one, the window last used.
 */
/** The image window's title: the picture's name, else the viewer's. */
function imageWindowTitle(request: ImageViewerRequest, fallback: string): string {
  const item = request.items[request.index]
  return item?.file?.name || item?.alt || fallback
}

/** Below this, the window is a box around a small picture; above this share of the screen, it covers the work. */
const IMAGE_WINDOW_MIN = { width: 480, height: 360 }
const IMAGE_WINDOW_SCREEN_SHARE = 0.85

/**
 * The image window's size: the picture at its own proportions (its size when known, else the thumbnail's), as large as
 * fits 85% of the screen, never below 480×360; centred on the window the picture was clicked in.
 */
function imageWindowBounds(request: ImageViewerRequest, origin: ViewerWindow): { width: number; height: number; left: number; top: number } {
  const item = request.items[request.index]
  const size = item?.size ?? (item ? decodedSizeOf(item.thumb) : null) ?? { width: 1040, height: 760 }
  const maxW = origin.screen.availWidth * IMAGE_WINDOW_SCREEN_SHARE
  const maxH = origin.screen.availHeight * IMAGE_WINDOW_SCREEN_SHARE
  const scale = Math.min(1, maxW / size.width, maxH / size.height)
  const width = Math.max(IMAGE_WINDOW_MIN.width, Math.round(size.width * scale))
  const height = Math.max(IMAGE_WINDOW_MIN.height, Math.round(size.height * scale))
  return { width, height, left: Math.round(origin.screenX + (origin.outerWidth - width) / 2), top: Math.round(origin.screenY + (origin.outerHeight - height) / 2) }
}

function viewerWindow(request: ImageViewerRequest): ViewerWindow {
  const thumb = request.items[request.index]?.thumb
  return thumb ? windowOf(thumb) : windowOf(requestDocument().documentElement)
}

interface OpenViewer {
  pswp: PhotoSwipe
  root: HTMLElement
  items: ImageViewerItem[]
  index: number
}

function ViewerButton({ label, testId, className, side, onClick, children }: {
  label: string
  testId: string
  className?: string
  side?: 'prev' | 'next'
  onClick: () => void
  children: ReactNode
}) {
  return (
    <IconButton aria-label={label} data-testid={testId} data-side={side} className={`gg-image-viewer__btn ${className ?? ''}`} size="lg" onClick={onClick}>
      {children}
    </IconButton>
  )
}

function useImageViewerActions(
  current: ImageViewerItem,
  mobile: boolean,
  t: TFunction<'main'>,
  toast: ReturnType<typeof useToast>['toast'],
) {
  const [copying, setCopying] = useState(false)
  const { copied, confirm } = useCopyConfirmation(current)

  const handleDownload = useCallback(async () => {
    try {
      const blob = await fetchBlob(current.full ? await current.full() : current.url)
      await downloadBlob(blob, downloadNameFor(current, blob.type))
    } catch (error) {
      rendererLogger('chat/file-open').error({ error }, 'image download failed')
      toast(t('shell.imagePreview.downloadFailed'), 'error', safeFailureLine(String((error as Error)?.message ?? error)))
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
      await writeImageBlobToClipboard(await fetchImageAsPngBlob(current.full ? await current.full() : current.url))
      if (mobile) confirm()
      else toast(t('shell.imagePreview.copied'), 'success')
    } catch (error) {
      toast(t('shell.imagePreview.copyFailed'), 'error', safeFailureLine(String((error as Error)?.message ?? error)))
    } finally {
      setCopying(false)
    }
  }, [copying, current, t, toast, mobile, confirm])

  return { copied, handleCopy, handleDownload }
}

function imageIsReading(slide: PhotoSwipe['currSlide'], data: ViewerSlide | undefined, current: ImageViewerItem) {
  return data?.item === current && !slide?.content.isError()
    && (slide?.content.state !== 'loaded' || (current.full && data.src !== data.original))
}

function imageReadStatus(data: ViewerSlide | undefined, reading: boolean | undefined, index: number, fileText: TFunction<'messaging'>) {
  return data?.retry || reading ? <div key={index} className="gg-image-viewer__read" data-preview={data?.msrc && !data.fraction && !data.retry ? true : undefined} role="status">
    {data?.retry ? <>{data.why}<Button size="sm" onClick={data.retry}>{fileText('chatArea.filePreview.readAgain')}</Button></> : <>
      {fileText(data?.stalled ? 'chatArea.filePreview.stalled' : 'chatArea.filePreview.loading')}
      {data?.fraction !== undefined ? <progress className="gg-progress" max={1} value={data.fraction} /> : null}
    </>}
  </div> : null
}

function ImageViewerChrome({ viewer, mobile, onEdit }: { viewer: OpenViewer; mobile: boolean; onEdit: () => void }) {
  const { t } = useTranslation('main')
  const { t: fileText } = useTranslation('messaging')
  const { toast } = useToast()
  const { pswp, items, index } = viewer
  const current = items[index]
  const slide = pswp.currSlide
  const data = slide?.data as ViewerSlide | undefined
  const reading = imageIsReading(slide, data, current)
  const { copied, handleCopy, handleDownload } = useImageViewerActions(current, mobile, t, toast)

  // 手机的出口是左上返回箭头,桌面是右上 ✕;手机上滑动切图,不画箭头
  const close = (
    <ViewerButton label={t('shell.imagePreview.close')} testId={AUTOMATION_TEST_IDS.imagePreviewClose} onClick={() => pswp.close()}>
      {mobile ? <ChevronLeft /> : <X />}
    </ViewerButton>
  )
  return (
    <div className="gg-image-viewer__chrome pswp__hide-on-close" data-mobile={mobile || undefined}>
      <div className="gg-image-viewer__bar">
        {mobile ? close : null}
        <div className="gg-image-viewer__spacer" />
        <ViewerButton label={t('imageAnnotate.edit')} testId="image-preview-edit" onClick={onEdit}><Pencil /></ViewerButton>
        <ViewerButton label={t(mobile && copied ? 'shell.imagePreview.copied' : 'shell.imagePreview.copy')} testId={AUTOMATION_TEST_IDS.imagePreviewCopy} onClick={() => void handleCopy()}>
          {mobile && copied ? <Check /> : <Copy />}
        </ViewerButton>
        <output aria-live="polite" className="sr-only">{mobile && copied ? t('shell.imagePreview.copied') : ''}</output>
        <ViewerButton label={t('shell.imagePreview.download')} testId={AUTOMATION_TEST_IDS.imagePreviewDownload} onClick={() => void handleDownload()}>
          <Download />
        </ViewerButton>
        {mobile ? null : close}
      </div>
      {imageReadStatus(data, reading, index, fileText)}
      {!mobile && index > 0 ? (
        <ViewerButton label={t('shell.imagePreview.previous')} testId={AUTOMATION_TEST_IDS.imagePreviewPrev} className="gg-image-viewer__arrow" side="prev" onClick={() => pswp.prev()}>
          <ChevronLeft />
        </ViewerButton>
      ) : null}
      {!mobile && index < items.length - 1 ? (
        <ViewerButton label={t('shell.imagePreview.next')} testId={AUTOMATION_TEST_IDS.imagePreviewNext} className="gg-image-viewer__arrow" side="next" onClick={() => pswp.next()}>
          <ChevronRight />
        </ViewerButton>
      ) : null}
      {items.length > 1 ? <div className="gg-image-viewer__counter">{index + 1} / {items.length}</div> : null}
    </div>
  )
}

export function ImagePreviewProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation('main')
  const mobile = useMobileShell()
  const { toast } = useToast()
  const [viewer, setViewer] = useState<OpenViewer | null>(null)
  const [editing, setEditing] = useState<ImageViewerItem | null>(null)
  const annotating = editing !== null
  useLayoutEffect(() => {
    if (!annotating) return
    return commandRegistry.pauseShortcuts()
  }, [annotating])
  // 宿主只登记一次,打开时读最新的形态与文案
  const latest = useRef({ t, i18n, mobile, toast })
  latest.current = { t, i18n, mobile, toast }

  useEffect(() => {
    let active: PhotoSwipe | null = null
    // @@@one-viewer - the viewer is modal, so a request that lands while one is loading or open is a repeat
    // click (rapid clicks during the import / opening animation, where PhotoSwipe ignores destroy()) and is dropped.
    let holding = false
    let disposed = false
    // @@@image-window - on the desktop the viewer is a window of its own (owner 12-02, like WeChat's): the same pop-out
    // windows as a conversation's (screen-layout-actions openImageWindow, through the session page's bridge). One window
    // for the app: a picture opened while it is open replaces the one in it. Elsewhere (phone, web) it is the overlay.
    let windowed: { close: () => Promise<void> } | null = null
    let replacing = false
    const unregister = registerImageViewerHost((request) => {
      const openWindow = latest.current.mobile ? undefined : readSessionpageViewRequestBridge()?.openImageWindow
      if (holding && !(openWindow && active)) return request.items.forEach(item => item.release?.())
      holding = true
      // What had the keys before (an App page's <webview>, a list): it has them again once the viewer is closed.
      const origin = viewerWindow(request)
      const { activeElement, body } = origin.document
      const focused = activeElement instanceof origin.HTMLElement && activeElement !== body ? activeElement : null
      const ownWindow = openWindow ? openWindow({
        title: imageWindowTitle(request, latest.current.t('shell.imagePreview.dialog')),
        bounds: imageWindowBounds(request, origin),
        onClosed: () => active?.destroy(),
      }) : null
      Promise.all([import('photoswipe'), ownWindow])
        .then(([{ default: PhotoSwipeCtor }, handle]) => {
          if (disposed) return void handle?.close()
          const view = handle ? (handle.win as ViewerWindow) : origin
          // The window already showed a picture: that viewer goes, the window stays (it is this one's now).
          if (active) {
            replacing = true
            active.destroy()
            replacing = false
          }
          windowed = handle
          const { t: translate, mobile: isMobile } = latest.current
          const pswp = new PhotoSwipeCtor(viewerOptions(request, view, isMobile, translate('shell.imagePreview.loadFailed'), handle !== null))
          if (handle) {
            // Closed in its window (Esc, ×, a click on the backdrop): the window leaves the screen first, then the viewer is
            // taken down in it (aux-windows @@@aux-window-closing) — ❌ a window left showing the page with the viewer gone.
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
          wireViewer(pswp, view, translate('shell.imagePreview.dialog'), () => {
            setViewer(open => open?.pswp === pswp ? { ...open } : open)
          }, (item, error) => {
            const target = item.resource?.target
            return (async () => {
              const holder = target?.kind === 'file' ? await unreadableHolder(target.itemId, target.version) : null
              if (pswp.isDestroying || !pswp.isOpen || request.items[pswp.currIndex] !== item) return null
              if (holder) return holderText(holder)
              const { t, toast } = latest.current
              toast(t('shell.imagePreview.loadFailed'), 'error', messageForUser(error))
              return null
            })()
          })
          let unbindMenu: (() => void) | undefined
          const bindMenu = () => {
            unbindMenu?.()
            const { quote, resource } = request.items[pswp.currIndex] ?? {}
            unbindMenu = (quote || resource) && pswp.element ? bindFileViewerMenu(pswp.element, () => ({ resource, quote: () => {
              pswp.close()
              if (quote) return quote()
              if (resource?.target.kind === 'file' && resource.target.version !== undefined) return quoteChatFile(resource.target.itemId, resource.target.version, null)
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
            active = null
            holding = false
            // Closed in its window (Esc, ×, a click on the backdrop): the window goes too; replaced: the window stays.
            if (handle && windowed === handle && !replacing) {
              windowed = null
              void handle.close()
            }
            setViewer((open) => (open?.pswp === pswp ? null : open))
            setEditing(null)
            if (focused?.isConnected) focused.focus({ preventScroll: true })
          })
          active = pswp
          holding = true
          pswp.init()
          if (!pswp.element) throw new Error('PhotoSwipe did not create its root element')
          // In its own window the viewer is the window: its top bar is where the window is dragged (imagePreview.css).
          if (handle) pswp.element.dataset.ownWindow = ''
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
  const imageBounds = useCallback(() => openPswp?.currSlide?.content.element?.getBoundingClientRect(), [openPswp])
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
  useEffect(() => {
    if (!viewer || editing) return
    const view = windowOf(viewer.root)
    const editKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== 'e' || !isTopLayer()) return
      if (event.target instanceof view.HTMLElement && event.target.closest('input,textarea,[contenteditable="true"]')) return
      event.preventDefault(); event.stopPropagation(); setEditing(viewer.items[viewer.index])
    }
    view.addEventListener('keydown', editKey, true)
    return () => view.removeEventListener('keydown', editKey, true)
  }, [viewer, editing, isTopLayer])
  useEffect(() => {
    if (!openPswp?.element) return
    const view = windowOf(openPswp.element)
    // 这扇窗(@@@viewer-window)的 window 捕获阶段先于 document 上的 Esc 和页签快捷键监听,
    // 在这里沿同一条路径关闭并截住按键,避免关掉底下的对话框或页签。
    const onCloseCapture = (event: KeyboardEvent) => {
      const closeShortcut = matchesKeyboardEvent(event, 'Mod+W', readRendererPlatform() === 'mac' ? 'mac' : 'windows')
      if ((event.key !== 'Escape' && !closeShortcut) || event.isComposing || !isTopLayer()) return
      event.stopPropagation()
      event.preventDefault()
      if (editing && event.target instanceof view.HTMLElement && event.target.closest('input,textarea,[contenteditable="true"]')) {
        event.target.blur()
        viewer?.root.querySelector<HTMLElement>('.ia-editor')?.focus()
      } else if (editing) setEditing(null)
      else openPswp.close()
    }
    view.addEventListener('keydown', onCloseCapture, { capture: true })
    return () => view.removeEventListener('keydown', onCloseCapture, { capture: true })
  }, [openPswp, editing, isTopLayer, viewer])

  // @@@edit-no-flash - until the editor can show the picture, the viewer stays as it was: its chrome while the editor's code
  // loads, its picture under the editor's loading page until that page is due (annotate.css `.ia-loading`).
  const chrome = viewer ? <ImageViewerChrome viewer={viewer} mobile={mobile} onEdit={() => setEditing(viewer.items[viewer.index])} /> : null
  return (
    <>
      {children}
      {viewer ? createPortal(editing ? <Suspense fallback={chrome}>
        <UiPortalContainerProvider value={viewer.root}><AnnotateEditor item={editing} imageBounds={imageBounds} mobile={mobile} onCancel={() => setEditing(null)} onDone={() => viewer.pswp.close()} /></UiPortalContainerProvider>
      </Suspense> : chrome, viewer.root) : null}
    </>
  )
}
