import { MAX_FILE_BYTES, MAX_STICKER_BYTES, MAX_THUMBNAIL_BYTES, THUMB_EDGE } from './stickerLimits'
import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { sourceFrames, prepareMotion, MotionError } from './stickerMotion'
import { scaleBitmap } from '../files/imagePreview'
import { staticStickerRaster } from './stickerRasterContainer'

export const STICKER_IMPORT_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
export { MAX_FILE_BYTES, MAX_STICKER_BYTES, MAX_THUMBNAIL_BYTES } from './stickerLimits'
const MAX_AREA = 2048 * 2048
const MAX_EDGE = 4096

export class StickerShelfError extends Error {
  readonly code: 'size' | 'format' | 'pixels' | 'animated' | 'busy'
  constructor(code: StickerShelfError['code']) { super(code); this.code = code }
}

export type PreparedSticker = { name: string; picture: Blob; thumbnail: Blob }

/** Generate bounded, metadata-free original and grid derivatives at save time. */
const preparedFiles = new WeakMap<File, Promise<PreparedSticker>>()
const queued: Array<() => void> = []
let decoding = 0
async function boundedNormalize(file: File) {
  if (decoding >= 2) {
    if (queued.length >= 8) throw new StickerShelfError('busy')
    await new Promise<void>(run => queued.push(run))
  } else decoding++
  try { return await normalizeSticker(file) }
  finally { const next = queued.shift(); if (next) next(); else decoding-- }
}
export function prepareSticker(file: File): Promise<PreparedSticker> {
  let work = preparedFiles.get(file)
  if (!work) {
    work = boundedNormalize(file).catch(error => { preparedFiles.delete(file); throw error })
    preparedFiles.set(file, work)
  }
  return work
}
async function normalizeSticker(file: File): Promise<PreparedSticker> {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new StickerShelfError('size')
  // Inspect dimensions before asking the platform to decode the input. JPEG headers can extend past a small prefix.
  const header = new Uint8Array(await file.arrayBuffer())
  const size = imagePixelSize(header)
  if (!size) throw new StickerShelfError('format')
  if (size.width > MAX_EDGE || size.height > MAX_EDGE || size.width * size.height > MAX_AREA) throw new StickerShelfError('pixels')
  // Restrict which decoder can receive the bytes; do not trust the file name or the picker-supplied MIME type.
  const type = header[0] === 0x89 ? 'image/png' : header[0] === 0xff ? 'image/jpeg' : header[0] === 0x47 ? 'image/gif' : 'image/webp'
  let frames: number
  try { frames = sourceFrames(header, type) }
  catch (error) { throw new StickerShelfError(error instanceof MotionError ? 'animated' : 'format') }
  const name = safeStickerName(file.name.replace(/\.[^.]*$/, ''))
  if (frames > 1) {
    try { return { name, ...await prepareMotion(file.slice(0, file.size, type), header.buffer, frames, size, { full: MAX_STICKER_BYTES, thumb: MAX_THUMBNAIL_BYTES }) } }
    catch { throw new StickerShelfError('animated') }
  }
  let picture: Blob, thumbnail: Blob
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(file.slice(0, file.size, type))
    const image = bitmap
    const raster = async (edge: number, quality: number, square = false) => staticStickerRaster(
      (await scaleBitmap(image, { fit: 'edge', max: edge, type: 'image/webp', quality }, square)).blob)
    picture = await raster(512, 0.92)
    if (picture.size > MAX_STICKER_BYTES) picture = await raster(240, 0.78)
    thumbnail = await raster(THUMB_EDGE, 0.80, true)
    if (thumbnail.size > MAX_THUMBNAIL_BYTES) thumbnail = await raster(THUMB_EDGE, 0.55, true)
  } catch { throw new StickerShelfError('format') }
  finally { bitmap?.close() }
  // A canvas lacking a WebP encoder may produce PNG instead. Both are safe raster outputs.
  if (!['image/webp', 'image/png'].includes(picture.type) || !['image/webp', 'image/png'].includes(thumbnail.type) || !picture.size || picture.size > MAX_STICKER_BYTES
    || !thumbnail.size || thumbnail.size > MAX_THUMBNAIL_BYTES) throw new StickerShelfError('size')
  // Rendering uses plain text, and attachments only use a leaf filename. Strip direction overrides and path separators.
  return { name, picture, thumbnail }
}

export function safeStickerName(raw: string) {
  return Array.from(raw.replace(/[\\/<>:"|?*\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()).slice(0, 64).join('') || 'sticker'
}
