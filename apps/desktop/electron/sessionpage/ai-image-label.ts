import { AI_PLATE_FILL, AI_PLATE_OPACITY, AI_WORDS, AI_WORDS_FILL, aiImageMark } from '../../shared/ai-image-mark'
import type { GeneratedImage } from '../mcp/gugu-image-generation'
import { withAiRecords } from './ai-image-records'

// @@@ai-image-label - what a generated picture carries where the installation declares `ai_content_label`
// (《人工智能生成合成内容标识办法》 art. 4 and 5): the words in a corner of the picture itself, and the record in the
// file's metadata. Both are in the bytes, so every copy, forward and download of the file keeps them.

/** The picture with the mark drawn on it, upright, in the same format and size. Its records are lost on the way. */
export type DrawAiMark = (bytes: Uint8Array, contentType: GeneratedImage['contentType']) => Promise<Uint8Array>

/**
 * Drawn by libvips through sharp, in the headless server. Never in Electron: the desktop package ships without sharp,
 * and its window draws instead (electron/imagePreview.ts rendererMarkPicture).
 */
export const nodeDrawAiMark: DrawAiMark = async (bytes, contentType) => {
  const { default: sharp } = await import('sharp')
  const { width, height, orientation = 1 } = await sharp(bytes).metadata()
  // Orientations 5 to 8 lie on their side: upright, the two sides change places.
  const { plate, words, scale } = orientation >= 5 ? aiImageMark(height, width) : aiImageMark(width, height)
  const left = Math.floor(plate.x), top = Math.floor(plate.y)
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(plate.width) + 1}" height="${Math.ceil(plate.height) + 1}">`
    + `<rect x="${plate.x - left}" y="${plate.y - top}" width="${plate.width}" height="${plate.height}" rx="${plate.radius}" fill="${AI_PLATE_FILL}" fill-opacity="${AI_PLATE_OPACITY}"/>`
    + `<path transform="translate(${words.x - left} ${words.y - top}) scale(${scale})" fill="${AI_WORDS_FILL}" d="${AI_WORDS}"/></svg>`)
  const image = sharp(bytes).rotate().composite([{ input: overlay, left, top }]).keepIccProfile()
  if (contentType === 'image/jpeg') image.jpeg({ quality: 95 })
  if (contentType === 'image/webp') image.webp({ quality: 95 })
  return new Uint8Array(await image.toBuffer())
}

/** The same picture, saying it is AI-generated. `producer` names the service that made it. */
export async function labelAiImage(picture: GeneratedImage, producer: string, draw: DrawAiMark): Promise<GeneratedImage> {
  const drawn = await draw(picture.bytes, picture.contentType)
  return { bytes: withAiRecords(picture.bytes, drawn, picture.contentType, producer), contentType: picture.contentType }
}
