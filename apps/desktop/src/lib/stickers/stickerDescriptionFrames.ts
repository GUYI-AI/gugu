import { scaleBitmap } from '../files/imagePreview'
import { openFrameDecoder, sourceFrames } from './stickerMotion'
import { stickerBase64 } from './stickerLibraryWire'

const dataUrl = async (blob: Blob) => `data:${blob.type};base64,${await stickerBase64(blob)}`

/** Only the bounded, metadata-free derivative already accepted by the personal library reaches the model. */
export async function stickerDescriptionFrames(picture: Blob, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted()
  const input = await picture.arrayBuffer()
  const count = sourceFrames(new Uint8Array(input), picture.type)
  if (count === 1) return [await dataUrl(picture)]
  const decoder = await openFrameDecoder(picture, input)
  try {
    if (decoder.tracks.selectedTrack?.frameCount !== count) throw new Error('Sticker frame count changed')
    const images: string[] = []
    for (const frameIndex of new Set([0, Math.floor((count - 1) / 2), count - 1])) {
      signal.throwIfAborted()
      const { image } = await decoder.decode({ frameIndex, completeFramesOnly: true })
      try {
        const bitmap = await createImageBitmap(image)
        try { images.push(await dataUrl((await scaleBitmap(bitmap, { fit: 'edge', max: 512, type: 'image/webp' })).blob)) }
        finally { bitmap.close() }
      } finally { image.close() }
    }
    signal.throwIfAborted()
    return images
  } finally { decoder.close() }
}
