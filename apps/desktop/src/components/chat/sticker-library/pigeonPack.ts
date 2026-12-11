import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { MAX_STICKER_BYTES } from '@/lib/stickers/stickerLimits'
import manifest from './pigeon/manifest.json'

const images = import.meta.glob('./pigeon/*.{png,webp}', {
  eager: true, import: 'default', query: '?url&no-inline',
}) as Partial<Record<string, string>>

export const pigeonPackItems = manifest.map(({ id, name }) => ({
  id, name, thumbnail: images['./pigeon/' + id + '.webp'] ?? '',
  picture: images['./pigeon/' + id + '.png'],
}))

export async function loadPigeonSticker(item: typeof pigeonPackItems[number], signal: AbortSignal) {
  if (!item.picture) throw new Error('Missing built-in sticker')
  const response = await fetch(item.picture, { signal })
  if (!response.ok) throw new Error('Built-in sticker unavailable')
  const image = await response.blob()
  if (!image.size || image.size > MAX_STICKER_BYTES) throw new Error('Invalid built-in sticker size')
  const bytes = new Uint8Array(await image.arrayBuffer())
  const size = bytes[0] === 0x89 && imagePixelSize(bytes)
  if (!size || size.width > 512 || size.height > 512) throw new Error('Invalid built-in sticker format')
  signal.throwIfAborted()
  const bitmap = await createImageBitmap(image)
  bitmap.close()
  signal.throwIfAborted()
  return new File([bytes], item.name + '.png', { type: 'image/png' })
}
