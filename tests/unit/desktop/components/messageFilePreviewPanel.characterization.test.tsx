// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { createReactHarness } from '../../../support/testHarness'

type PreviewProps = ComponentProps<typeof MessageFilePreviewPanel>
const file = { fileName: 'notes.txt', sizeBytes: 0, mimeType: 'text/plain' }
let harness: ReturnType<typeof createReactHarness>

beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup() })

const render = (props: Partial<PreviewProps>) => harness.render(
  <MessageFilePreviewPanel file={file} kind="text" loading={false} content={null} onClose={() => {}} {...props} />,
)
const loading = () => harness.container.querySelector('[data-testid="message-file-preview-loading"]')
const content = () => harness.container.querySelector('[data-file-selection]')!

it('keeps a fast pending read quiet and shows progress once it speaks', async () => {
  await render({ loading: true, loadingQuiet: true, loadingLabel: 'Reading notes', loadingFraction: 0.25 })
  expect(loading()?.hasAttribute('data-quiet')).toBe(true)
  expect(loading()?.textContent).toBe('')
  expect(content().querySelector('progress')).toBeNull()

  await render({ loading: true, loadingLabel: 'Reading notes', loadingFraction: 0.25 })
  expect(loading()?.hasAttribute('data-quiet')).toBe(false)
  expect(loading()?.textContent).toBe('Reading notes')
  expect(content().querySelector('progress')?.value).toBe(0.25)
})

it('offers read again ahead of the fallback action when a file could not be read', async () => {
  const readAgain = vi.fn()
  const fallback = <button type="button" data-fallback="">Fallback action</button>
  const failure = { error: 'Read failed', unreadableAction: fallback }
  await render({ ...failure, onReadAgain: readAgain })
  expect(content().querySelector('[role="alert"]')?.textContent).toBe('Read failed')
  expect(content().querySelector('[data-fallback]')).toBeNull()
  await act(async () => content().querySelector('button')!.click())
  expect(readAgain).toHaveBeenCalledOnce()

  await render(failure)
  expect(content().querySelector('button')?.hasAttribute('data-fallback')).toBe(true)
})

it('uses the media URL and gives the same video element to its error handler', async () => {
  const onVideoError = vi.fn()
  await render({ kind: 'video', videoUrl: 'blob:video-fixture', onVideoError })
  const video = content().querySelector('video')!
  expect(video.getAttribute('src')).toBe('blob:video-fixture')
  expect(video.controls && video.autoplay && video.playsInline).toBe(true)
  await act(async () => video.dispatchEvent(new Event('error')))
  expect(onVideoError).toHaveBeenCalledExactlyOnceWith(video)
})

it("reads a picture with the panel's one loading look: a spinner in the middle, no words, 200 ms after the wait began", async () => {
  const picture = { fileName: 'plan.png', sizeBytes: 2_431_703, mimeType: 'image/png' }
  const spinner = () => content().querySelector<HTMLElement>('[data-testid="page-loading"] [data-delayed]')
  vi.useFakeTimers({ now: 10_000 })
  try {
    // Slow, with progress: still the spinner alone (❌ 「读取文件中…」, ❌ a progress bar).
    await render({ file: picture, kind: 'image', loading: true, loadingFraction: 0.25 })
    expect(content().textContent).toBe('')
    expect(content().querySelector('progress')).toBeNull()
    expect(spinner()?.style.animationDelay).toBe('200ms')
    // The tab's waiting page showed it 150 ms ago: the read goes on from there, not 200 ms more.
    await render({ file: picture, kind: 'image', loading: true, loadingSince: 9_850 })
    expect(spinner()?.style.animationDelay).toBe('50ms')
    await render({ file: picture, kind: 'image', loading: true, loadingSince: 9_000 })
    expect(spinner()?.style.animationDelay).toBe('0ms')
  } finally { vi.useRealTimers() }
})

it('swaps the spinner for the whole picture: it stays until the picture is decoded, ❌ a picture drawn a band at a time', async () => {
  const picture = { fileName: 'plan.png', sizeBytes: 2_431_703, mimeType: 'image/png' }
  const decoded = Promise.withResolvers<void>()
  // jsdom has no decode(): a stand-in for the case, removed after it.
  const had = 'decode' in HTMLImageElement.prototype
  if (!had) Object.defineProperty(HTMLImageElement.prototype, 'decode', { value: () => Promise.resolve(), configurable: true, writable: true })
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() => decoded.promise)
  try {
    await render({ file: picture, kind: 'image', loading: false, content: 'blob:picture', loadingSince: Date.now() })
    const img = () => content().querySelector('img')!
    const spinner = () => content().querySelector('[data-testid="page-loading"]')
    // The bytes are here, the picture is not drawn yet: the spinner's place, the picture unseen.
    expect(spinner()).not.toBeNull()
    expect(img().style.visibility).toBe('hidden')
    await act(async () => { img().dispatchEvent(new Event('load')) })
    expect(decode).toHaveBeenCalledOnce()
    expect(spinner()).not.toBeNull()
    await act(async () => { decoded.resolve(); await decoded.promise })
    expect(spinner()).toBeNull()
    expect(img().style.visibility).not.toBe('hidden')
  } finally {
    decode.mockRestore()
    if (!had) delete (HTMLImageElement.prototype as { decode?: unknown }).decode
  }
})
