import type { PictureSource, PreparedPicture } from '@gugu/session-ui/react/components'
import { IMAGE_PREVIEW, type ScaleImage, type ScaledImage } from '../../../shared/image-preview'

/**
 * An image scaled down in a renderer: upright, no wider (`fit: 'width'`) or no longer on its long edge (`fit: 'edge'`)
 * than `max` px, never enlarged. createImageBitmap decodes off the page's thread, so neither this page nor Electron main
 * (which sends its images here, electron/imagePreview.ts) stops while a photo decodes.
 */
export async function scaleImage(file: Blob, { fit, max, type, quality }: ScaleImage): Promise<ScaledImage> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas'), scale = Math.min(1, max / (fit === 'width' ? bitmap.width : Math.max(bitmap.width, bitmap.height)))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d'); if (!context) throw new Error('Image scaling is unavailable')
    // The default ('low') aliases a 7× reduction: a 12 MP photo's preview came out speckled and several times larger.
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Image scaling is unavailable')), type, quality))
    return { blob, width: canvas.width, height: canvas.height }
  } finally { bitmap.close() }
}

/** An image's own pixel size; none where this renderer cannot decode it (a local decoder need not read every uploadable format). */
export async function imageSize(file: Blob): Promise<{ width: number; height: number } | undefined> {
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return undefined
  try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
}

/** Pixels a thumbnail can paint synchronously, independently of the document's URL cache. */
export type LocalPicture = PreparedPicture

async function localPicture(file: Blob, contentType: string): Promise<LocalPicture | undefined> {
  if (typeof createImageBitmap !== 'function') return
  const bitmap = await createImageBitmap(file).catch(() => undefined)
  if (!bitmap) return
  const size = { width: bitmap.width, height: bitmap.height }
  try {
    // Animated media and formats the native decoder cannot classify retain their live image element.
    if (typeof ImageDecoder === 'undefined' || !await ImageDecoder.isTypeSupported(contentType)) return size
    const decoder = new ImageDecoder({ type: contentType, data: file.stream() })
    try {
      await decoder.tracks.ready
      if (decoder.tracks.selectedTrack?.animated !== false) return size
    } finally { decoder.close() }
    const scale = Math.min(1, IMAGE_PREVIEW.max / Math.max(size.width, size.height))
    const pixels = await createImageBitmap(bitmap, {
      resizeWidth: Math.max(1, Math.round(scale * size.width)),
      resizeHeight: Math.max(1, Math.round(scale * size.height)),
      resizeQuality: 'high',
    })
    return { ...size, pixels }
  } catch { return size }
  finally { bitmap.close() }
}

type LocalSource = PictureSource & { url: string; holders: number }
const localSources = new WeakMap<Blob, LocalSource>()

/** Drafts and sent attachments share the exact selected file's image and display address. Each holder releases once. */
export function acquireFilePreview(file: Blob, contentType: string | null) {
  let source = localSources.get(file)
  if (!source) {
    const ready = contentType ? localPicture(file, contentType).then(image => image ?? null) : Promise.resolve(null)
    const created: LocalSource = { url: URL.createObjectURL(file), ready, current: contentType ? 'preparing' : null, holders: 0 }
    void ready.then(image => { created.current = image })
    source = created
    localSources.set(file, source)
  }
  const current = source
  current.holders++
  let held = true
  return { source: current, release() {
    if (!held) return
    held = false
    if (--current.holders) return
    localSources.delete(file)
    URL.revokeObjectURL(current.url)
    void current.ready.then(image => image?.pixels?.close())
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
