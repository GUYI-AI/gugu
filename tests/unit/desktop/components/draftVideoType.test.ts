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
