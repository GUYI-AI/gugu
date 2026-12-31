// 全 app 唯一的看图查看器(PhotoSwipe,宿主是 components/ImagePreviewProvider)的入口与纯函数。
// 入口是模块函数而不是 React context:会话页是另一棵 React 树,context 伸不过去。

import type { FileProgress } from '@gugu/core/shared/fileResolver'
import type { ResourceContext } from '@/session/shared/resource-actions'
import { savedFileName } from '@/session/shared/extensions/app-runtime-protocol'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { drawnSvgImage } from '@gugu/session-chat-ui/svg'

/**
 * A file the person opens (a click or link, 「在新标签页打开」, 「在旁边打开」) or an App page opens (`files.openWith`) that no
 * App claims opens here when it is an image this viewer draws. An agent's open_in_tab is the one tab a picture gets.
 */
export function opensInImageViewer(name: string, contentType: string | null | undefined): boolean {
  return isRenderableImage(name, contentType ?? undefined)
}

export interface ImageViewerItem {
  /** Actual origin, never inferred from whichever conversation is behind the viewer. */
  source?: { chatId: string; messageId?: string }
  resource?: ResourceContext
  /** A chat's file: it downloads, and takes its system rows, as its message's does. */
  fileSource?: import('@gugu/core/shared/ui/attachmentModels').AttachmentSource
  url: string
  /** A file can open before its display-only thumbnail arrives. */
  preview?: (progress?: FileProgress) => Promise<string>
  /** URLs owned by this request, released when the viewer closes. */
  release?: () => void
  alt: string
  /** Original file facts; alt is display text, not a download name. */
  file?: { name: string; contentType?: string | null }
  /** 页面上那张缩略图:从它放大进入、关闭时缩回去,并提前知道原图尺寸;没有就淡入淡出。 */
  thumb?: HTMLElement | null
  /**
   * The picture's box on the window when it is not an element of this document (an App page's cell, `openingViewOf`):
   * opened from and closed back to as `thumb` is, drawn cropped to fill it (object-fit: cover).
   */
  thumbRect?: { x: number; y: number; width: number; height: number }
  /** 气泡里画的是缩略图时:取原图(object URL)。查看器先用 url 打开,翻到这一张再换成原图。 */
  full?: (progress?: FileProgress) => Promise<string>
  /** `full`'s address when this device already has the original, else nothing: never downloads. */
  kept?: () => Promise<string | null>
  /** 原图的像素尺寸,取自文件记录。查看器从打开到关闭都按它排版:缩略图、原图只是画进同一个框的像素。 */
  size?: Size
  /** File previews keep their existing citation producer when opening the shared image viewer. */
  quote?: () => Promise<void> | void
  /** An unsent composer image: the editor's Done hands the edited copy back here, in its place. */
  replace?: (file: File, caption: string) => void
  /** An unsent photo that goes compressed unless it is set to Original here. `choose` keeps `chosen` as it is drawn. */
  original?: { readonly chosen: boolean; choose: (original: boolean) => void }
}

/** 缩略图 <img> → 取它原图的办法(附件进群文件夹 ③:气泡用 CDN 缩略图,原图到看的时候才下)。 */
const fullImageLoaders = new WeakMap<HTMLImageElement, Pick<ImageViewerItem, 'full' | 'kept' | 'fileSource' | 'resource' | 'file' | 'source' | 'size'>>()
export function registerFullImage(thumb: HTMLImageElement, original: Required<Pick<ImageViewerItem, 'full' | 'kept'>> & Pick<ImageViewerItem, 'fileSource'>, resource?: ResourceContext, file?: ImageViewerItem['file'], source?: ImageViewerItem['source'], size?: Size): () => void {
  const entry = { ...original, resource, file, ...(source ? { source } : {}), ...(size ? { size } : {}) }
  fullImageLoaders.set(thumb, entry)
  return () => {
    if (fullImageLoaders.get(thumb) === entry) fullImageLoaders.delete(thumb)
  }
}

export interface Size {
  width: number
  height: number
}

interface ThumbBounds {
  x: number
  y: number
  w: number
  /** 缩略图按 object-fit: cover 裁过时可见的那一块,PhotoSwipe 用它做裁切过渡。 */
  innerRect?: { x: number; y: number; w: number; h: number }
}

/** A bubble may supply its image or a container from another window. */
export function thumbnailImage(thumb: HTMLElement | null | undefined): HTMLImageElement | null {
  return thumb?.tagName === 'IMG' ? thumb as HTMLImageElement : thumb?.querySelector('img') ?? null
}

/** 已解码的 <img> 的 natural 尺寸。只有它画的就是原图(没有另取原图的办法)时,这才是原图尺寸。 */
export function decodedSizeOf(thumb: HTMLElement | null | undefined): Size | null {
  const img = thumbnailImage(thumb)
  if (!img || !img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return null
  return { width: img.naturalWidth, height: img.naturalHeight }
}

/** 缩略图在屏幕上画出原图的矩形;盒子不在视口里返回 undefined(缩回看不见的位置不如淡出)。 */
export function thumbBoundsFor(rect: DOMRectReadOnly, objectFit: string, image: Size, viewport: Size): ThumbBounds | undefined {
  if (rect.width <= 0 || rect.height <= 0) return undefined
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= viewport.width || rect.top >= viewport.height) return undefined
  if (objectFit === 'cover') {
    const scale = Math.max(rect.width / image.width, rect.height / image.height)
    const offsetX = (rect.width - image.width * scale) / 2
    const offsetY = (rect.height - image.height * scale) / 2
    return { x: rect.left + offsetX, y: rect.top + offsetY, w: image.width * scale, innerRect: { w: rect.width, h: rect.height, x: offsetX, y: offsetY } }
  }
  if (objectFit === 'contain') {
    const scale = Math.min(rect.width / image.width, rect.height / image.height)
    return { x: rect.left + (rect.width - image.width * scale) / 2, y: rect.top + (rect.height - image.height * scale) / 2, w: image.width * scale }
  }
  return { x: rect.left, y: rect.top, w: rect.width }
}

/** 普通手机截图约 2.2,整张放进一屏正好;滚动长截图常在 4 以上。 */
const LONG_IMAGE_ASPECT = 3

/** 长图:又细又长,按宽铺开(不放大)后一屏放不下。按宽铺开、从顶端读,而不是缩成一条细线。 */
export function isLongImage(image: Size, panArea: Size): boolean {
  return image.height / image.width >= LONG_IMAGE_ASPECT && image.height * Math.min(1, panArea.width / image.width) > panArea.height
}

/**
 * `fit` 是 PhotoSwipe 算的「整张放进视口、不放大」。initial:打开时;secondary:双击去的那档,至少 initial 的
 * 两倍(PhotoSwipe 默认 min(1, 3×fit) 对小图恰好是 1,双击没反应);max:捏合上限,至少原图 200%。
 */
export function zoomLevelsFor(image: Size, panArea: Size, fit: number): { initial: number; secondary: number; max: number } {
  const initial = isLongImage(image, panArea) ? Math.min(1, panArea.width / image.width) : fit
  const secondary = Math.max(initial * 2, Math.min(1, fit * 3))
  return { initial, secondary, max: Math.max(2, secondary, initial * 4) }
}

/** Adapt file facts (or a plain image URL) to the shared save-name contract. */
export function downloadNameFor(item: Pick<ImageViewerItem, 'url' | 'file'>, contentType?: string): string {
  // A query or fragment can contain slashes. Keep escaped path characters intact.
  const path = /^(data|blob):/.test(item.url) ? '' : item.url.split(/[?#]/, 1)[0]!
  const nameFromUrl = path.replace(/^(?:https?:)?\/\/[^/]*/i, '').split('/').pop()
  return savedFileName({ name: item.file?.name ?? (nameFromUrl || 'image'), contentType: item.file?.contentType || contentType })
}

// 只有一个宿主,挂载时登记、卸载时注销。
export interface ImageViewerRequest {
  items: ImageViewerItem[]
  index: number
}

type ImageViewerHost = (request: ImageViewerRequest) => void

let host: ImageViewerHost | null = null

export function registerImageViewerHost(next: ImageViewerHost): () => void {
  if (host) throw new Error('image viewer host is already registered; the app mounts exactly one ImagePreviewProvider')
  host = next
  return () => {
    if (host === next) host = null
  }
}

export function openImageViewer(items: ImageViewerItem[], index = 0): void {
  if (!host) throw new Error('image viewer host is not mounted')
  if (items.length === 0) throw new Error('openImageViewer needs at least one image')
  host({ items, index: Math.max(0, Math.min(index, items.length - 1)) })
}

/** A drawn diagram (a mermaid block, chat or transcript) opens in this viewer, as any picture: themed as the page is now. */
export function openDiagramViewer(svg: string, thumb?: HTMLElement | null): void {
  const { src, width, height } = drawnSvgImage(svg, thumb ?? document.documentElement)
  openImageViewer([{ url: src, alt: '', file: { name: 'diagram.svg', contentType: 'image/svg+xml' }, size: { width, height }, thumb }])
}

// 画廊 = 此刻渲染在带 IMAGE_GALLERY_ATTR 的容器里、带 IMAGE_VIEWER_SRC_ATTR(原图地址)的缩略图,按文档顺序。
const IMAGE_GALLERY_ATTR = 'data-image-gallery'
const IMAGE_VIEWER_SRC_ATTR = 'data-image-viewer-src'

function itemFromThumb(thumb: HTMLImageElement): ImageViewerItem {
  const url = thumb.getAttribute(IMAGE_VIEWER_SRC_ATTR)
  if (!url) throw new Error(`image thumbnail is missing ${IMAGE_VIEWER_SRC_ATTR}`)
  return { url, alt: thumb.alt, thumb, ...fullImageLoaders.get(thumb) }
}

function galleryAround(thumb: HTMLImageElement): ImageViewerRequest {
  const scope = thumb.closest(`[${IMAGE_GALLERY_ATTR}]`)
  if (!scope) return { items: [itemFromThumb(thumb)], index: 0 }
  const thumbs = Array.from(scope.querySelectorAll<HTMLImageElement>(`img[${IMAGE_VIEWER_SRC_ATTR}]`))
  const index = thumbs.indexOf(thumb)
  if (index < 0) throw new Error(`clicked thumbnail is not marked with ${IMAGE_VIEWER_SRC_ATTR}`)
  return { items: thumbs.map(itemFromThumb), index }
}

export function openImageFromThumb(thumb: HTMLImageElement): void {
  const { items, index } = galleryAround(thumb)
  openImageViewer(items, index)
}

/**
 * 输入框里的附件 chip:图片进查看器并返回 true;文本附件返回 false,交回宿主的附件对话框。
 * The chip is a thumbnail as a message's is (`openImageFromThumb`): it opens out of the `cell` with the pixels the chip
 * already drew, never by reading the bytes again after the opening animation.
 */
export function openComposerImage(attachment: { kind: 'image' | 'file'; name: string; previewUrl?: string; mimeType?: string }, cell?: HTMLElement, replace?: ImageViewerItem['replace'], original?: ImageViewerItem['original']): boolean {
  if (attachment.kind !== 'image' || !attachment.previewUrl) return false
  openImageViewer([{ url: attachment.previewUrl, alt: attachment.name, file: { name: attachment.name, contentType: attachment.mimeType }, thumb: cell, ...(replace ? { replace } : {}), ...(original ? { original } : {}) }])
  return true
}
