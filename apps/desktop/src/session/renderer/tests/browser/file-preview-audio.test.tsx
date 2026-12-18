import { afterEach, assert, expect, it } from 'vitest'
import { MessageFilePreview, type HostedPreviewFile } from '@/components/chat/MessageFilePreview'
import { getLocaleSnapshot, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import mp3Url from '../../../../../../mobile/runtime/fixtures/synthetic-silence-id3.mp3?url'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

const locale = getLocaleSnapshot().preference
let host: ReturnType<typeof createReactHarness>
afterEach(() => {
  host?.cleanup()
  setLocalePreference(locale)
})

async function open(fileName: string, blob: Blob) {
  setLocalePreference('en-US')
  host = createReactHarness()
  const file: HostedPreviewFile = {
    kind: 'file', fileName, mimeType: blob.type, sizeBytes: blob.size,
    source: { kind: 'hosted', key: fileName, read: async () => blob },
  }
  await renderWithAppProviders(host, <MessageFilePreview file={file} onClose={() => {}} />)
}

it('loads an MP3 with native controls and releases the player on close', async () => {
  await open('sample.mp3', await (await fetch(mp3Url)).blob())
  const audio = host.container.querySelector('audio')
  assert.instanceOf(audio, HTMLAudioElement)
  await until('audio metadata or decoder error', () => !!audio.error || audio.readyState >= HTMLMediaElement.HAVE_METADATA)
  expect(audio.error).toBeNull()
  expect(audio.duration).toBeGreaterThan(0)
  expect(audio.controls).toBe(true)
  expect(audio.paused).toBe(true)
  await host.render(null)
  expect(audio.hasAttribute('src')).toBe(false)
})

it('keeps the unsupported message for an unknown binary attachment', async () => {
  await open('sample.bin', new Blob([new Uint8Array([0, 255])], { type: 'application/octet-stream' }))
  await until('binary preview response', () => !!host.container.querySelector('[data-file-selection]')?.textContent)
  expect(host.container.textContent).toContain('This file type cannot be previewed here.')
  expect(host.container.querySelector('audio')).toBeNull()
})
