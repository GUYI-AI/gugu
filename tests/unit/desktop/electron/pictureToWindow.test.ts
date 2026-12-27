/**
 * An account's process has no renderer: it sends a picture to its window, which scales or marks it (imagePreview.ts).
 * The link (as JSON, as it goes) and the renderer are stood in for.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ renderer: vi.fn(), window: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/ipc-bridge', () => ({ invokeRendererImages: f.renderer }))
vi.mock('../../../../apps/desktop/electron/foundation/server/window-calls', async original => ({ ...await original<object>(), callWindow: f.window }))
const { answerMarkPicture, answerScaleImage, rendererMarkPicture, rendererScaleImage } = await import('../../../../apps/desktop/electron/imagePreview')

const edge = { fit: 'edge', max: 256, type: 'image/webp', quality: 0.9 } as const
const small = { bytes: new Uint8Array([7, 8, 9]), type: 'image/webp', width: 256, height: 192 }
const overLink = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown
beforeEach(() => {
  vi.stubEnv('GUGU_SERVER_MODE', '1')
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  f.window.mockImplementation(async (method: string, params: unknown) =>
    overLink(await (method === 'markPicture' ? answerMarkPicture : answerScaleImage)(overLink(params))))
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })
const sentBytes = () => Buffer.from((f.renderer.mock.calls[0]![1] as { bytes: Uint8Array }).bytes)

it('scales a picture through the window, whatever its size', async () => {
  const photo = new Uint8Array(12 * 1024 * 1024).fill(5)
  f.renderer.mockResolvedValue(small)
  await expect(rendererScaleImage(photo, 'image/jpeg', edge)).resolves.toEqual(small)
  expect(f.renderer.mock.calls[0]).toMatchObject(['scale', { contentType: 'image/jpeg', ...edge }])
  expect(sentBytes().equals(Buffer.from(photo))).toBe(true)
})

it('hands a picture to mark to the window the same way', async () => {
  const marked = new Uint8Array([4, 5, 6])
  f.renderer.mockResolvedValue({ bytes: marked })
  await expect(rendererMarkPicture(new Uint8Array([1, 2, 3]), 'image/png')).resolves.toEqual(marked)
  expect(f.renderer.mock.calls[0]).toMatchObject(['mark', { contentType: 'image/png' }])
  expect([...sentBytes()]).toEqual([1, 2, 3])
})

it.each([
  ['the window cannot decode it', () => f.renderer.mockRejectedValue(new Error('The source image could not be decoded')), /could not be decoded/],
  ['the account is not shown any more, or the link closed', () => f.window.mockRejectedValue(new Error('This window does not show that account now')), /does not show/],
  ['the window answers something else', () => f.window.mockResolvedValue({}), /base64/],
])('says why when %s', async (_name, fail, why) => {
  fail()
  await expect(rendererScaleImage(new Uint8Array([1]), 'image/png', edge)).rejects.toThrow(why)
})

it('a window with its account in one process hands the picture to its renderer as before', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '0')
  f.renderer.mockResolvedValue(small)
  await expect(rendererScaleImage(new Uint8Array([1, 2]), 'image/png', edge)).resolves.toEqual(small)
  expect(f.renderer).toHaveBeenCalledExactlyOnceWith('scale', { bytes: new Uint8Array([1, 2]), contentType: 'image/png', ...edge })
  expect(f.window).not.toHaveBeenCalled()
})
