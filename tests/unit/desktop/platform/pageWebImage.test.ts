// A web picture read by the page itself (phones and the web build): the size limit holds while the bytes arrive.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUnsupportedPlatform } from '../../../../apps/desktop/src/platform/unsupported'

const { fetchWebImage } = createUnsupportedPlatform('web', 'web')
const MB = 1024 ** 2
/** An image answer that sends a megabyte each time it is asked, `count` of them, and notes what was asked of it. */
const answer = (count: number, headers: Record<string, string> = {}) => {
  const sent = { pieces: 0, cancelled: false }
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent.pieces === count) return controller.close()
      sent.pieces += 1
      controller.enqueue(new Uint8Array(MB))
    },
    cancel() { sent.cancelled = true },
  }, { highWaterMark: 0 })
  vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'content-type': 'image/png', ...headers } }))
  return sent
}
afterEach(() => vi.unstubAllGlobals())

describe('the page’s fetchWebImage', () => {
  it('reads a picture within the limit', async () => {
    answer(20)
    const picture = await fetchWebImage('https://pics.example.org/a.png')
    expect(picture.type).toBe('image/png')
    expect(picture.size).toBe(20 * MB)
  })

  it('ends the download past 20 MB, whatever length the answer declares', async () => {
    const sent = answer(100, { 'content-length': '4' })
    await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow(/20 MB/)
    expect(sent).toEqual({ pieces: 21, cancelled: true })
  })

  it('reads none of an answer that declares itself larger, or is not a picture', async () => {
    const refused: Record<string, string>[] = [{ 'content-length': String(21 * MB) }, { 'content-type': 'text/html' }]
    for (const headers of refused) {
      const sent = answer(100, headers)
      await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow()
      expect(sent).toEqual({ pieces: 0, cancelled: true })
    }
  })
})
