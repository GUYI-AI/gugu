import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { stickerDescriptionFrames } from '@/lib/stickers/stickerDescriptionFrames'

const mocks = vi.hoisted(() => ({ count: vi.fn(), open: vi.fn(), scale: vi.fn(), decode: vi.fn(), close: vi.fn(), imageClose: vi.fn(), bitmapClose: vi.fn() }))
vi.mock('@/lib/stickers/stickerMotion', () => ({ sourceFrames: mocks.count, openFrameDecoder: mocks.open }))
vi.mock('@/lib/files/imagePreview', () => ({ scaleBitmap: mocks.scale }))
const picture = new Blob(['synthetic pixels'], { type: 'image/webp' })
beforeEach(() => {
  vi.resetAllMocks()
  mocks.count.mockReturnValue(8)
  mocks.open.mockResolvedValue({ tracks: { selectedTrack: { frameCount: 8 } }, decode: mocks.decode, close: mocks.close })
  mocks.decode.mockImplementation(async () => ({ image: { close: mocks.imageClose } }))
  vi.stubGlobal('createImageBitmap', vi.fn().mockImplementation(async () => ({ close: mocks.bitmapClose })))
  mocks.scale.mockResolvedValue({ blob: new Blob(['frame'], { type: 'image/png' }) })
})
afterEach(() => vi.unstubAllGlobals())
it('sends only one bounded still image without decoding or altering its bytes', async () => {
  mocks.count.mockReturnValue(1)
  expect(await stickerDescriptionFrames(picture, new AbortController().signal)).toEqual(['data:image/webp;base64,' + btoa('synthetic pixels')])
  expect(mocks.open).not.toHaveBeenCalled()
})
it('samples chronological first/middle/last frames and closes every decoder and surface', async () => {
  const images = await stickerDescriptionFrames(picture, new AbortController().signal)
  expect(images).toHaveLength(3)
  expect(mocks.decode.mock.calls.map(call => call[0].frameIndex)).toEqual([0, 3, 7])
  expect(mocks.scale).toHaveBeenCalledWith(expect.anything(), { fit: 'edge', max: 512, type: 'image/webp' })
  expect(mocks.close).toHaveBeenCalledOnce(); expect(mocks.imageClose).toHaveBeenCalledTimes(3); expect(mocks.bitmapClose).toHaveBeenCalledTimes(3)
})
it('does not send a duplicate middle frame for a two-frame animation', async () => {
  mocks.count.mockReturnValue(2)
  mocks.open.mockResolvedValue({ tracks: { selectedTrack: { frameCount: 2 } }, decode: mocks.decode, close: mocks.close })
  expect(await stickerDescriptionFrames(picture, new AbortController().signal)).toHaveLength(2)
  expect(mocks.decode.mock.calls.map(call => call[0].frameIndex)).toEqual([0, 1])
})
it('a failed frame encoding closes the image, bitmap and decoder without returning partial evidence', async () => {
  mocks.scale.mockRejectedValue(new Error('decoder failed'))
  await expect(stickerDescriptionFrames(picture, new AbortController().signal)).rejects.toThrow('decoder failed')
  expect(mocks.close).toHaveBeenCalledOnce(); expect(mocks.imageClose).toHaveBeenCalledOnce(); expect(mocks.bitmapClose).toHaveBeenCalledOnce()
})
