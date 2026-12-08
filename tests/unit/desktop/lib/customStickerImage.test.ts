import { beforeEach, expect, it, vi } from 'vitest'
import { scaleImage } from '@/lib/files/imagePreview'
import { prepareSticker } from '@/lib/stickers/customStickerImage'

vi.mock('@/lib/files/imagePreview', () => ({ scaleImage: vi.fn() }))
const scale = vi.mocked(scaleImage)
const encoded = (type = 'image/webp') => ({ width: 8, height: 4, blob: new Blob(['canonical'], { type }) })

function png(width: number, height: number, name = 'sample.png') {
  const data = new Uint8Array(24)
  data.set([0x89, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  const v = new DataView(data.buffer)
  v.setUint32(16, width); v.setUint32(20, height)
  return new File([data], name, { type: 'application/octet-stream' })
}

beforeEach(() => { scale.mockReset().mockResolvedValue(encoded()) })
it('requires bounded raster bytes rather than trusting the extension or declared type', async () => {
  await expect(prepareSticker(new File(['<svg/>'], 'cat.png', { type: 'image/png' }))).rejects.toMatchObject({ code: 'format' })
  await expect(prepareSticker(new File([], 'cat.png'))).rejects.toMatchObject({ code: 'size' })
  await expect(prepareSticker(new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'cat.png'))).rejects.toMatchObject({ code: 'size' })
  await expect(prepareSticker(png(4097, 1))).rejects.toMatchObject({ code: 'pixels' })
  await expect(prepareSticker(png(2049, 2048))).rejects.toMatchObject({ code: 'pixels' })
  expect(scale).not.toHaveBeenCalled()
})

it('sends the sniffer MIME to the decoder and stores only re-encoded blobs with a safe leaf name', async () => {
  const { picture, thumbnail, name } = await prepareSticker(png(12, 8, 'party/猫\u202e.png'))
  expect(name).toBe('party猫')
  expect(await picture.text()).toBe('canonical')
  expect(await thumbnail.text()).toBe('canonical')
  expect(scale.mock.calls[0]![0].type).toBe('image/png')
  expect(scale.mock.calls[0]![1].max).toBe(512)
  expect(scale.mock.calls[1]![0]).toBe(picture)
  expect(scale.mock.calls[1]![1].max).toBe(96)
})

it('rejects truncated inputs even when they have a valid header, and bounds stored thumbnail size', async () => {
  scale.mockRejectedValueOnce(new Error('decoder refused'))
  await expect(prepareSticker(png(64, 64))).rejects.toMatchObject({ code: 'format' })
  scale.mockResolvedValueOnce(encoded()).mockResolvedValue({
    ...encoded(), blob: new Blob([new Uint8Array(13 * 1024)], { type: 'image/webp' }),
  })
  await expect(prepareSticker(png(64, 64))).rejects.toMatchObject({ code: 'size' })
})
