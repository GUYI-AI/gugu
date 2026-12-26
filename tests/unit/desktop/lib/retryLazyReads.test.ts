// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { registerPastedScreenshot, screenshotPreview, selectedScreenshot } from '@/lib/files/pastedScreenshot'
import { compressImage } from '@/lib/files/compressImage'
import { createGugu } from '@/session/app-runtime/create-gugu'

vi.mock('@/lib/files/compressImage', () => ({ compressImage: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
})

const failure = new Error('transient')

async function recovers<T>(load: () => Promise<T>, expected: T) {
  const first = load()
  expect(load()).toBe(first)
  await expect(first).rejects.toBe(failure)
  const second = load()
  expect(await second).toEqual(expected)
  expect(load()).toBe(second)
}

it('reads the same screenshot again after preview bytes reject', async () => {
  const read = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(new Uint8Array([65]).buffer)
  const file = Object.assign(new File([], 'a.png', { type: 'image/png' }), { arrayBuffer: read })
  await recovers(() => screenshotPreview(file), 'data:image/png;base64,QQ==')
  expect(read).toHaveBeenCalledTimes(2)
})

it('retries failed compression without replacing the source File', async () => {
  const file = new File([], 'b.png', { type: 'image/png' })
  const compressed = new File(['smaller'], 'b.jpeg')
  registerPastedScreenshot(file)
  vi.mocked(compressImage).mockRejectedValueOnce(failure).mockResolvedValueOnce(compressed)
  await recovers(() => selectedScreenshot(file), compressed)
  expect(await selectedScreenshot(file)).toBe(compressed)
  expect(compressImage).toHaveBeenCalledTimes(2)
})

it.each(['codemirror', 'markdown'] as const)('retries an App %s load on the same API instance', async verb => {
  const result = { ready: true }
  const load = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue({ codemirror: result, markdownFor: async () => result })
  const api = createGugu({ appFiles: {}, onFilesChanged: () => () => {} } as never, { files: vi.fn(), [verb]: load })
  await recovers(api[verb] as () => Promise<typeof result>, result)
  expect(load).toHaveBeenCalledTimes(2)
})
