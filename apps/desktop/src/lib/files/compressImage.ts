/**
 * The one way an image is made smaller before it is sent; `sendsCompressed` decides which images go through it.
 * - JPEG at 0.85: every WebView encodes it; iOS cannot encode WebP from a canvas.
 * - At most 2048×2048 worth of pixels rather than a 2048 long edge: a 1080×2400 phone screenshot keeps every pixel and
 *   its text stays sharp, while a 12 MP photo still comes down to about 2450×1630.
 * - JPEG has no alpha: transparent pixels land on white, not black.
 * A GIF or SVG keeps its bytes, and so does an image that is already small, one this device cannot decode, or one the
 * encoding does not make smaller. Attaching an image as a file also preserves its bytes.
 */
/** How an image came into a composer: a phone photo (Photos, Camera, recent photos), a paste, a drop, a picked file. */
export type ImageSource = 'photo' | 'paste' | 'drop' | 'file'

/**
 * The one rule for which images are sent compressed. To an agent: photos and pastes. To people: photos only, and the
 * selected photos' Original option takes that back; what they paste keeps its pixels. A picked or dropped file is always
 * sent as itself.
 */
export function sendsCompressed(to: 'agent' | 'people', source: ImageSource | undefined): boolean {
  return source === 'photo' || (to === 'agent' && source === 'paste')
}

const MAX_PIXELS = 2048 * 2048
const QUALITY = 0.85
const SMALL_ENOUGH = 512 * 1024

export async function compressImage(file: File): Promise<File> {
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return file
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return file
  try {
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)))
    if (scale === 1 && file.size <= SMALL_ENOUGH) return file
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return file
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], (file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified })
  } finally {
    bitmap.close()
  }
}
