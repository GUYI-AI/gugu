/**
 * A video in a message is shown by its picture only once that picture can be drawn. A session's file is read a part at a time
 * over that session's own read; a web address is not read at all. Never an empty frame: until then, and otherwise, it is the
 * file card.
 * The read layer is real; only the session machine's chunk read is stood in for, over a real recording.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BufferTarget, CanvasSource, Output, WebMOutputFormat } from 'mediabunny'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { MediaAttachmentBubble } from '@/components/chat/MediaAttachmentBubble'
import { lendSessionFileReader } from '@/lib/sessionFileReaders'
import { LocalizationProvider } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/i18n/registerMessagingCatalog'

let view: ReturnType<typeof createReactHarness>
let returnReader = () => {}
/** Every state the bubble was drawn in: a video frame with no picture, however briefly, is counted. */
let bare = 0
let watched: MutationObserver
beforeEach(() => {
  view = createReactHarness()
  bare = 0
  watched = new MutationObserver(() => { if (frame() && !picture()?.naturalWidth) bare++ })
  watched.observe(view.container, { childList: true, subtree: true, attributes: true })
})
afterEach(() => { watched.disconnect(); returnReader(); view.cleanup(); vi.restoreAllMocks() })

/** A red opening frame, then sixteen seconds of noise: a few MB, of which the cover needs the start and the index. */
async function recording({ width = 640, height = 360, frames = 160, bitrate = 6_000_000 } = {}): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height), paint = canvas.getContext('2d')!
  const pixels = paint.createImageData(width, height)
  const target = new BufferTarget()
  const output = new Output({ format: new WebMOutputFormat(), target })
  const picture = new CanvasSource(canvas, { codec: 'vp8', bitrate, keyFrameInterval: 1 })
  output.addVideoTrack(picture)
  await output.start()
  for (let frame = 0; frame < frames; frame++) {
    for (let at = 0; at < pixels.data.length; at += 65_536) crypto.getRandomValues(pixels.data.subarray(at, Math.min(at + 65_536, pixels.data.length)))
    paint.putImageData(pixels, 0, 0)
    if (frame === 0) { paint.fillStyle = '#f00'; paint.fillRect(0, 0, width, height) }
    await picture.add(frame / 10, 1 / 10)
  }
  await output.finalize()
  return new Uint8Array(target.buffer!)
}

function sessionKeeps(bytes: Uint8Array, line: Promise<void> = Promise.resolve()) {
  const asked = { calls: 0, bytes: 0, whole: 0 }
  returnReader = lendSessionFileReader('session', {
    whole: async () => { asked.whole++; return new Blob([bytes as BlobPart], { type: 'video/webm' }) },
    chunk: async (_path, offset, length) => {
      asked.calls++
      await line
      const part = bytes.subarray(offset, offset + Math.min(length, 512 * 1024))
      asked.bytes += part.length
      let binary = ''
      for (let at = 0; at < part.length; at += 32_768) binary += String.fromCharCode(...part.subarray(at, at + 32_768))
      return { size: bytes.length, etag: '1', data: btoa(binary) }
    },
  })
  return asked
}

const video = (source: ParsedAttachment['source']): ParsedAttachment =>
  ({ kind: 'file', fileName: 'clip.webm', mimeType: 'video/webm', sizeBytes: 5, source })
const sessionVideo = (sha256: string) => video({ kind: 'session-file', sessionId: 'session', path: 'clip.webm', sha256 })
const inSession = sessionVideo('a'.repeat(64))

const show = (meta: ParsedAttachment) => renderWithAppProviders(view,
  <LocalizationProvider><MediaAttachmentBubble meta={meta} message={{ id: 'video', chat_id: 'chat' } as MessageItem} isMine={false} /></LocalizationProvider>)
const frame = () => view.container.querySelector('[data-testid="message-attachment-video"]')
const card = () => !frame() && !!view.container.textContent?.includes('clip.webm')
const picture = () => view.container.querySelector<HTMLImageElement>('[data-testid="message-attachment-video"] img')

it("draws a session video's cover from a part of it", async () => {
  const bytes = await recording()
  expect(bytes.length).toBeGreaterThan(4 * 1024 * 1024)
  const asked = sessionKeeps(bytes)
  await show(inSession)
  await until('the cover is drawn', () => !!picture()?.naturalWidth)
  expect(picture()!.naturalWidth).toBe(560)
  // The opening frame: the one that costs least to read.
  const seen = new OffscreenCanvas(1, 1).getContext('2d')!
  seen.drawImage(picture()!, 0, 0, 1, 1)
  const [red, green, blue] = seen.getImageData(0, 0, 1, 1).data
  expect([red! > 200, green! < 60, blue! < 60]).toEqual([true, true, true])
  expect(asked.whole).toBe(0)
  expect(asked.bytes).toBeLessThanOrEqual(bytes.length / 2)
  expect(bare).toBe(0)
})

it('stays the file card while a slow line brings the cover', async () => {
  let arrive = () => {}
  const asked = sessionKeeps(await recording(), new Promise<void>(resolve => { arrive = resolve }))
  await show(inSession)
  await until('the session is asked', () => asked.calls > 0)
  expect(card()).toBe(true)
  arrive()
  await until('the cover is drawn', () => !!picture()?.naturalWidth)
  expect(bare).toBe(0)
})

it('stays the file card when the session never answers', async () => {
  const asked = sessionKeeps(new Uint8Array(3 * 1024 * 1024), new Promise<void>(() => {}))
  await show(inSession)
  await until('the session is asked', () => asked.calls > 0)
  expect(card()).toBe(true)
  expect(bare).toBe(0)
})

it('stays the file card when what was read draws no picture', async () => {
  const bytes = await recording()
  const noPicture = new Blob(['not a picture'], { type: 'image/jpeg' })
  const offscreen = vi.spyOn(OffscreenCanvas.prototype, 'convertToBlob').mockResolvedValue(noPicture)
  const onscreen = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(noPicture))
  const decoded = vi.spyOn(HTMLImageElement.prototype, 'decode')
  sessionKeeps(bytes)
  await show(inSession)
  await until('the cover was made and refused', () => offscreen.mock.calls.length + onscreen.mock.calls.length > 0)
  await until('a moment for it to be drawn', () => decoded.mock.calls.length > 0 || !!frame())
  await Promise.allSettled(decoded.mock.results.map(result => result.value as Promise<void>))
  expect(card()).toBe(true)
  expect(bare).toBe(0)
})

it("asks for less than the whole of a short video", async () => {
  const bytes = await recording({ width: 160, height: 90, frames: 10, bitrate: 500_000 })
  expect(bytes.length).toBeLessThan(512 * 1024)
  const asked = sessionKeeps(bytes)
  await show(inSession)
  await until('the session is asked', () => asked.calls > 0)
  await untilStable('the read has settled', () => `${asked.calls} ${!!frame()}`, 30)
  expect(asked.bytes).toBeLessThan(bytes.length)
  expect(asked.whole).toBe(0)
  expect(bare).toBe(0)
})

it('goes back to the file card when the message changes to a video whose read hangs', async () => {
  const bytes = await recording()
  sessionKeeps(bytes)
  await show(inSession)
  await until('the first cover is drawn', () => !!picture()?.naturalWidth)
  const asked = sessionKeeps(bytes, new Promise<void>(() => {}))
  await show(sessionVideo('b'.repeat(64)))
  await until('the session is asked for the new one', () => asked.calls > 0)
  expect(card()).toBe(true)
  expect(bare).toBe(0)
})

it('is the file card when the session file gives no cover', async () => {
  const asked = sessionKeeps(new Uint8Array(3 * 1024 * 1024))
  await show(inSession)
  await until('the session is read', () => asked.bytes > 0)
  expect(card()).toBe(true)
  expect(asked.whole).toBe(0)
  expect(bare).toBe(0)
})

it('is the file card where nothing lends the session read', async () => {
  await show(inSession)
  expect(card()).toBe(true)
  expect(bare).toBe(0)
})

it('is the file card for a web address, which is not fetched', async () => {
  const fetched = vi.spyOn(window, 'fetch')
  await show(video({ kind: 'url', url: 'https://files.invalid/clip.webm' }))
  expect(frame()).toBeNull()
  expect(view.container.textContent).toContain('clip.webm')
  expect(fetched.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes('files.invalid'))).toEqual([])
  fetched.mockRestore()
})
