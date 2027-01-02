import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { nodeImagePreview, nodeScaleImage } from '../../../../packages/core/src/local/files/nodeImagePreview'
// @ts-expect-error -- phone runtime module is untyped native ESM.
import { phoneImagePreview } from '../../../../apps/mobile/runtime/image-preview.mjs'

// Real bytes through the real decoders: the server's drawer (sharp) and the phone runtime's (photon) draw one preview.
const encoded = async (width: number, height: number, as: 'png' | 'jpeg', orientation?: number) => {
  const image = sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } })
  const bytes = await (as === 'png' ? image.png() : image.jpeg()).withMetadata(orientation ? { orientation } : {}).toBuffer()
  return new Blob([new Uint8Array(bytes)], { type: `image/${as}` })
}
const shape = async (blob: Blob) => {
  const { width, height, format, hasAlpha } = await sharp(new Uint8Array(await blob.arrayBuffer())).metadata()
  return { width, height, format, hasAlpha }
}

describe.each([
  ['server (sharp)', nodeImagePreview],
  ['phone (photon)', phoneImagePreview as typeof nodeImagePreview],
])('%s image preview', (_, draw) => {
  it('draws a JPEG 560 px wide, keeping its aspect', async () => {
    const preview = await draw(await encoded(4032, 3024, 'jpeg'), 'image/jpeg')
    expect(preview.type).toBe('image/jpeg')
    expect(await shape(preview)).toMatchObject({ width: 560, height: 420, format: 'jpeg' })
  })

  it('turns a photo upright by its EXIF orientation', async () => {
    const preview = await draw(await encoded(1200, 800, 'jpeg', 6), 'image/jpeg')
    expect(await shape(preview)).toMatchObject({ width: 560, height: 840 })
  })

  it('keeps a PNG a transparent PNG, and never enlarges a small image', async () => {
    const preview = await draw(await encoded(300, 200, 'png'), 'image/png')
    expect(preview.type).toBe('image/png')
    expect(await shape(preview)).toMatchObject({ width: 300, height: 200, format: 'png', hasAlpha: true })
  })

  it('rejects bytes it cannot decode', async () => {
    await expect(draw(new Blob([new Uint8Array([1, 2, 3])]), 'image/heic')).rejects.toThrow()
  })
})

it('the server draws an SVG at the size asked for, however small its markup says it is', async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><rect width="24" height="12" fill="#c33"/></svg>')
  const scaled = await nodeScaleImage(svg, 'image/svg+xml', { fit: 'edge', max: 256, type: 'image/webp' })
  expect([scaled.width, scaled.height]).toEqual([256, 128])
})
