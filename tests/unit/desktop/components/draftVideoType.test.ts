// @vitest-environment jsdom
// An album may name no type for a video: what it is comes from the one table, by its name.
import { expect, it, vi } from 'vitest'

const compress = vi.hoisted(() => ({ image: vi.fn(async (file: File) => file), video: vi.fn(async (file: File) => file) }))
vi.mock('../../../../apps/desktop/src/lib/files/compressImage', () => ({ compressImage: compress.image }))
vi.mock('../../../../apps/desktop/src/lib/files/video', () => ({ compressVideo: compress.video }))
const { draftPhoto } = await import('../../../../apps/desktop/src/components/chat/draftPhotos')

it.each(['clip.mp4', 'CLIP.MOV'])('compresses %s as a video though the album named no type', async name => {
  const file = new File(['video'], name)
  await draftPhoto(file).compressing
  expect(compress.video).toHaveBeenCalledWith(file)
  expect(compress.image).not.toHaveBeenCalled()
})

it('tells a video by its bytes where the name is shared, before choosing how it is made smaller', async () => {
  compress.video.mockClear(); compress.image.mockClear()
  const packets = new Uint8Array(376)
  packets[0] = packets[188] = 0x47
  const file = new File([packets], 'clip.mts')
  await draftPhoto(file).compressing
  expect(compress.video).toHaveBeenCalledWith(file)
  expect(compress.image).not.toHaveBeenCalled()
})

it('lets only what is known to be a picture go as a photo', async () => {
  compress.video.mockClear(); compress.image.mockClear()
  const file = new File(['video'], 'clip.3gp')
  await draftPhoto(file).compressing
  expect(compress.video).toHaveBeenCalledWith(file)
  expect(compress.image).not.toHaveBeenCalled()
})
