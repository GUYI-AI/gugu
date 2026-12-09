import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { scaleImage } from '../files/imagePreview'
import { staticStickerRaster } from './stickerRasterContainer'

export const STICKER_IMPORT_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
export const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_AREA = 2048 * 2048
const MAX_EDGE = 4096
export const MAX_STICKER_BYTES = 256 * 1024
export const MAX_THUMBNAIL_BYTES = 12 * 1024

export class StickerShelfError extends Error {
  readonly code: 'size' | 'format' | 'pixels'
  constructor(code: StickerShelfError['code']) { super(code); this.code = code }
}

export type PreparedSticker = { name: string; picture: Blob; thumbnail: Blob }

/** Both preview and attachment are re-encoded still images. Never persist EXIF, an SVG, a remote URL or the original bytes. */
export async function prepareSticker(file: File): Promise<PreparedSticker> {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new StickerShelfError('size')
  // Inspect dimensions before asking the platform to decode the input. JPEG headers can extend past a small prefix.
  const header = new Uint8Array(await file.arrayBuffer())
  const size = imagePixelSize(header)
  if (!size) throw new StickerShelfError('format')
  if (size.width > MAX_EDGE || size.height > MAX_EDGE || size.width * size.height > MAX_AREA) throw new StickerShelfError('pixels')
  // Restrict which decoder can receive the bytes; do not trust the file name or the picker-supplied MIME type.
  const type = header[0] === 0x89 ? 'image/png' : header[0] === 0xff ? 'image/jpeg' : header[0] === 0x47 ? 'image/gif' : 'image/webp'
  let picture: Blob, thumbnail: Blob
  try {
    picture = await staticStickerRaster((await scaleImage(file.slice(0, file.size, type), { fit: 'edge', max: 512, type: 'image/webp', quality: 0.92 })).blob)
    if (picture.size > MAX_STICKER_BYTES) picture = await staticStickerRaster((await scaleImage(picture, { fit: 'edge', max: 240, type: 'image/webp', quality: 0.78 })).blob)
    thumbnail = await staticStickerRaster((await scaleImage(picture, { fit: 'edge', max: 96, type: 'image/webp', quality: 0.8 })).blob)
    if (thumbnail.size > MAX_THUMBNAIL_BYTES) thumbnail = await staticStickerRaster((await scaleImage(thumbnail, { fit: 'edge', max: 48, type: 'image/webp', quality: 0.65 })).blob)
  } catch { throw new StickerShelfError('format') }
  // A canvas lacking a WebP encoder may produce PNG instead. Both are safe raster outputs.
  if (!['image/webp', 'image/png'].includes(picture.type) || !['image/webp', 'image/png'].includes(thumbnail.type) || !picture.size || picture.size > MAX_STICKER_BYTES
    || !thumbnail.size || thumbnail.size > MAX_THUMBNAIL_BYTES) throw new StickerShelfError('size')
  // Rendering uses plain text, and attachments only use a leaf filename. Strip direction overrides and path separators.
  return { name: safeStickerName(file.name.replace(/\.[^.]*$/, '')), picture, thumbnail }
}

export function safeStickerName(raw: string) {
  return Array.from(raw.replace(/[\\/<>:"|?*\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()).slice(0, 64).join('') || 'sticker'
}
