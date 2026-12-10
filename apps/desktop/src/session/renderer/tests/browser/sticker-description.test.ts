import { expect, it, vi } from 'vitest'
import { prepareSticker } from '@/lib/stickers/customStickerImage'
import { stickerDescriptionFrames } from '@/lib/stickers/stickerDescriptionFrames'
import { savePickedStickers } from '@/components/chat/sticker-library/stickerShelfMutations'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), patch: vi.fn(), write: vi.fn(), notice: vi.fn(), controller: new AbortController() }))
vi.mock('@/lib/voice/voice-access', () => ({ gatewayVoiceInvoke: mocks.invoke }))
vi.mock('@/lib/stickers/stickerLibraryRepository', () => ({
  patchStickerDescription: mocks.patch, writeOneSticker: mocks.write, stickerOwnerSignal: () => mocks.controller.signal,
  removeSticker: vi.fn(), readStickerUndoCopy: vi.fn(), updateSticker: vi.fn(),
}))
vi.mock('@/lib/notices', () => ({ notify: mocks.notice }))

/** A synthetic red/blue/red GIF, never a person's image. */
function animation() {
  const bytes = [71,73,70,56,57,97, 1,0,1,0,0x80,0,0, 255,0,0, 0,0,255]
  for (const color of [0, 1, 0]) bytes.push(0x21,0xf9,4,0,10,0,0,0, 0x2c,0,0,0,0,1,0,1,0,0, 2,2,color ? 0x4c : 0x44,1,0)
  return new File([Uint8Array.from([...bytes, 0x3b])], 'three-color.gif', { type: 'image/gif' })
}
async function center(data: string) {
  const image = new Image()
  image.src = data
  await image.decode()
  const canvas = new OffscreenCanvas(1, 1), context = canvas.getContext('2d')!
  context.drawImage(image, 0, 0, 1, 1)
  return Array.from(context.getImageData(0, 0, 1, 1).data)
}
it('normalizes a real animation then sends three genuinely different sampled frames in order', async () => {
  const { picture } = await prepareSticker(animation())
  const images = await stickerDescriptionFrames(picture, new AbortController().signal)
  expect(images).toHaveLength(3)
  const [first, middle, last] = await Promise.all(images.map(center))
  expect(first![0]).toBeGreaterThan(first![2]!)
  expect(middle![2]).toBeGreaterThan(middle![0]!)
  expect(last).toEqual(first)
})
it('the actual import path saves an animation before description, then patches all four fields with one ticket', async () => {
  const metadata = { description: 'Red and blue alternate', search_terms: ['colors'], usage_scenarios: ['surprise'], image_text: '' }
  mocks.controller = new AbortController()
  mocks.notice.mockClear(); mocks.patch.mockReset().mockResolvedValue({ status: 'ok', revision: 2 })
  mocks.write.mockReset().mockImplementation(async (_owner, item) => ({ id: item.id, status: 'imported' }))
  mocks.invoke.mockReset().mockImplementation(async (body: { action: string; session_id: string }) => body.action === 'issue'
    ? { session_id: body.session_id, model_id: 'synthetic-vision', token: 'synthetic-no-real-charge', relay_url: 'https://gateway.example.test', expires_at: new Date(Date.now() + 600000).toISOString() }
    : { revoked: true })
  let release!: () => void
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    await new Promise<void>(resolve => { release = resolve })
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(metadata) } }] }), { status: 200 })
  })
  try {
    const refreshed = vi.fn()
    expect(await savePickedStickers('fixture-owner', [animation()], undefined, refreshed)).toBe(1)
    expect(mocks.write).toHaveBeenCalledOnce(); expect(refreshed).toHaveBeenCalledOnce()
    expect(mocks.notice).toHaveBeenCalledOnce(); expect(mocks.patch).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    const body = JSON.parse(String(request.mock.calls[0]![1]!.body))
    expect(body.model).toBe('synthetic-vision')
    expect(body.messages[1].content).toHaveLength(3)
    release()
    await vi.waitFor(() => expect(mocks.patch).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(2))
    expect(mocks.patch.mock.calls[0]![2]).toEqual(metadata)
    expect(mocks.invoke.mock.calls.at(-1)![0].action).toBe('revoke')
    expect(mocks.write.mock.calls[0]![1].name).toBe('three-color')
  } finally { mocks.controller.abort(); request.mockRestore() }
})
