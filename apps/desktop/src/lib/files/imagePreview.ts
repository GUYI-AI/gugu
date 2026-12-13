import { IMAGE_PREVIEW, type ScaleImage, type ScaledImage } from '../../../shared/image-preview'

/**
 * An image scaled down in a renderer: upright, no wider (`fit: 'width'`) or no longer on its long edge (`fit: 'edge'`)
 * than `max` px, never enlarged. createImageBitmap decodes off the page's thread, so neither this page nor Electron main
 * (which sends its images here, electron/imagePreview.ts) stops while a photo decodes.
 */
export async function scaleImage(file: Blob, { fit, max, type, quality }: ScaleImage): Promise<ScaledImage> {
  const bitmap = await createImageBitmap(file)
  try { return await scaleBitmap(bitmap, { fit, max, type, quality }) }
  finally { bitmap.close() }
}

/** Make several sizes from one decoded source. Square previews pad without cropping. */
export async function scaleBitmap(bitmap: ImageBitmap, { fit, max, type, quality }: ScaleImage, square = false): Promise<ScaledImage> {
  const scale = Math.min(1, max / (fit === 'width' ? bitmap.width : Math.max(bitmap.width, bitmap.height)))
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = square ? max : width; canvas.height = square ? max : height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image scaling is unavailable')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2), width, height)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image scaling is unavailable')), type, quality))
  return { blob, width: canvas.width, height: canvas.height }
}

type ImageSize = { width: number; height: number }
const measured = new WeakMap<Blob, Promise<ImageSize | undefined>>()

/**
 * An image's own pixel size; none where this renderer cannot decode it (a local decoder need not read every uploadable
 * format). Decoded once per file: a picture picked into a composer starts at once (attachmentFileSelection), so a send
 * that measures its pictures before drawing them (sendAttachmentBatch, holdTurnFile) finds the answer ready.
 */
export function imageSize(file: Blob): Promise<ImageSize | undefined> {
  let size = measured.get(file)
  if (!size) measured.set(file, size = decodedSize(file))
  return size
}

async function decodedSize(file: Blob): Promise<ImageSize | undefined> {
  if (file.type === 'image/svg+xml') return svgSize(await file.text())
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file) } catch { return undefined }
  try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
}

/**
 * An SVG's size as its own markup states it (`createImageBitmap` decodes no SVG): its width and height in px, else its
 * viewBox's, a missing one of the two taken from the viewBox's shape. One with only a viewBox has no size of its own and
 * is drawn 0×0 by its pixels alone, so the message carries this one. None: neither says.
 */
function svgSize(text: string): ImageSize | undefined {
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement
  if (root.localName !== 'svg') return undefined
  const length = (name: string) => { const value = root.getAttribute(name)?.trim() ?? ''; return /^(\d*\.)?\d+(px)?$/.test(value) ? parseFloat(value) : undefined }
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number).slice(2)
  const ratio = box.length === 2 && box[0]! > 0 && box[1]! > 0 ? box[0]! / box[1]! : undefined
  let width = length('width'), height = length('height')
  if (ratio && width === undefined && height === undefined) [width, height] = box
  else if (ratio && height === undefined && width !== undefined) height = width / ratio
  else if (ratio && width === undefined && height !== undefined) width = height * ratio
  return width && height ? { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) } : undefined
}

type LocalSource = { url: string; holders: number }
const localSources = new WeakMap<Blob, LocalSource>()

/** Drafts and sent attachments share the exact selected file's display address. Each holder releases once. */
export function acquireFilePreview(file: Blob) {
  let source = localSources.get(file)
  if (!source) {
    source = { url: URL.createObjectURL(file), holders: 0 }
    localSources.set(file, source)
  }
  const current = source
  current.holders++
  let held = true
  return { url: current.url, release() {
    if (!held) return
    held = false
    if (--current.holders) return
    localSources.delete(file)
    URL.revokeObjectURL(current.url)
  } }
}

export async function imagePreview(file: Blob): Promise<Blob> {
  return (await scaleImage(file, IMAGE_PREVIEW)).blob
}

/** Main's images, scaled here (the `images` renderer command; electron/imagePreview.ts asks). */
export const imageCommandHandlers = {
  scale: async (params: unknown) => {
    const { bytes, contentType, ...options } = params as { bytes: Uint8Array; contentType: string } & ScaleImage
    const scaled = await scaleImage(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }), options)
    return { bytes: new Uint8Array(await scaled.blob.arrayBuffer()), type: scaled.blob.type, width: scaled.width, height: scaled.height }
  },
}
