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
