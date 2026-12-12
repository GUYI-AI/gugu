import { imagePixelSize } from '@gugu/core/shared/imagePixelSize'
import { MAX_STICKER_BYTES } from './stickerLimits'
import { MOTION_PIXELS, sourceFrames } from './stickerMotion'

/** The marker is not a claim about original bytes. Check the actual container before asking the browser to animate it. */
export async function boundedStickerMotion(blob: Blob): Promise<boolean> {
  if (blob.type !== 'image/webp' || !blob.size || blob.size > MAX_STICKER_BYTES) return false
  const data = new Uint8Array(await blob.arrayBuffer())
  const size = imagePixelSize(data)
  if (!size || size.width > 512 || size.height > 512 || (data[20]! & 2) === 0) return false
  try {
    const frames = sourceFrames(data, 'image/webp')
    return frames > 1 && frames * size.width * size.height <= MOTION_PIXELS
  } catch { return false }
}
