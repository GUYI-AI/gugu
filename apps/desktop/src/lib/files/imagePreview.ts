import { AI_PLATE_FILL, AI_PLATE_OPACITY, AI_WORDS, AI_WORDS_FILL, aiImageMark } from '../../../shared/ai-image-mark'
import { IMAGE_PREVIEW, type ScaleImage, type ScaledImage } from '../../../shared/image-preview'
import { svgPixelSize } from '@gugu/core/shared/imagePixelSize'
import { resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { videoFrame } from './video'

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

/**
 * A generated picture with the AI mark on it (shared/ai-image-mark.ts), in the same format and size, upright. Main asks
 * (electron/imagePreview.ts rendererMarkPicture) and writes the file's records back itself.
 */
export async function markAiPicture(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width; canvas.height = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This window cannot draw on the picture')
    context.drawImage(bitmap, 0, 0)
    const { plate, words, scale } = aiImageMark(bitmap.width, bitmap.height)
    context.beginPath()
    context.roundRect(plate.x, plate.y, plate.width, plate.height, plate.radius)
    context.fillStyle = AI_PLATE_FILL
    context.globalAlpha = AI_PLATE_OPACITY
    context.fill()
    context.globalAlpha = 1
    context.translate(words.x, words.y)
    context.scale(scale, scale)
    context.fillStyle = AI_WORDS_FILL
    context.fill(new Path2D(AI_WORDS))
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('This window cannot encode the picture')), file.type, 0.95))
  } finally { bitmap.close() }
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
  let bitmap: ImageBitmap
  try {
    // createImageBitmap decodes no SVG: its size is the one its markup states. Known by its name as every send knows it
    // (an .svg may come with no type, a generic one or a charset).
    if (resolveFileMimeType(file) === 'image/svg+xml') return svgPixelSize(new Uint8Array(await file.slice(0, 4096).arrayBuffer())) ?? undefined
    bitmap = await createImageBitmap(file)
  } catch { return undefined }
  try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
}

const localSources = new WeakMap<Blob, { url: string; holders: number }>()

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

/** The preview a page offers for what it sends: an image scaled down, a video's frame at the same size. */
export async function mediaPreview(file: Blob, contentType: string): Promise<Blob> {
  if (!contentType.startsWith('video/')) return imagePreview(file)
  const bitmap = await createImageBitmap(await videoFrame(file, IMAGE_PREVIEW.max))
  try { return (await scaleBitmap(bitmap, IMAGE_PREVIEW)).blob }
  finally { bitmap.close() }
}

/** createImageBitmap decodes no SVG, so an <img> does; being vector, it is drawn at the size asked for, larger or smaller. */
async function scaleSvg(file: Blob, options: ScaleImage): Promise<ScaledImage> {
  const stated = svgPixelSize(new Uint8Array(await file.slice(0, 4096).arrayBuffer()))
  if (!stated) throw new Error('This SVG states no size')
  const scale = options.max / (options.fit === 'width' ? stated.width : Math.max(stated.width, stated.height))
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const bitmap = await createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(stated.width * scale)), resizeHeight: Math.max(1, Math.round(stated.height * scale)) })
    try { return await scaleBitmap(bitmap, options) }
    finally { bitmap.close() }
  } finally { URL.revokeObjectURL(url) }
}

/** Main's images, scaled here (the `images` renderer command; electron/imagePreview.ts asks). */
export const imageCommandHandlers = {
  scale: async (params: unknown) => {
    const { bytes, contentType, ...options } = params as { bytes: Uint8Array; contentType: string } & ScaleImage
    const picture = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType })
    const scaled = contentType === 'image/svg+xml' ? await scaleSvg(picture, options) : await scaleImage(picture, options)
    return { bytes: new Uint8Array(await scaled.blob.arrayBuffer()), type: scaled.blob.type, width: scaled.width, height: scaled.height }
  },
  mark: async (params: unknown) => {
    const { bytes, contentType } = params as { bytes: Uint8Array; contentType: string }
    const marked = await markAiPicture(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }))
    return { bytes: new Uint8Array(await marked.arrayBuffer()) }
  },
}
