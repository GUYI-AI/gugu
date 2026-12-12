import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { FileProgress } from '@gugu/core/shared/fileResolver'
import { MessageFilePreview } from '@/components/chat/MessageFilePreview'
import { getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { iosPlatform } from '@/platform/ios'
import { webPlatform } from '@/platform/web'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'

const externalFileOpen = vi.hoisted(() => ({ value: true }))
vi.mock('@/platform', async original => {
  const { platform } = await original<typeof import('@/platform')>()
  return { platform: { ...platform, capabilities: { ...platform.capabilities, get externalFileOpen() { return externalFileOpen.value } } } }
})

const resolve = vi.hoisted(() => vi.fn())
vi.mock('@/lib/fileAccess', async original => ({ ...await original<object>(), mainKeepsFiles: true, fileReader: () => ({ accountId: 'test' }), resolveFile: resolve }))

let host: ReturnType<typeof createReactHarness>
const locale = getLocaleSnapshot().preference
const loading = () => host.container.querySelector('[data-testid="message-file-preview-loading"]')
const bar = () => host.container.querySelector('progress')
const size = 3_879_731

afterEach(() => {
  host?.cleanup()
  resolve.mockReset()
  externalFileOpen.value = webPlatform.capabilities.externalFileOpen
  setLocalePreference(locale)
})

async function show(width: number, video = true, bytes = size) {
  await page.viewport(width, 740)
  const mobile = width === 375
  setLocalePreference(mobile ? 'zh-CN' : 'en-US')
  host = createReactHarness()
  const file = { kind: 'file' as const, fileName: video ? 'Project walkthrough.mp4' : 'Readme.txt',
    mimeType: video ? 'video/mp4' : 'text/plain', sizeBytes: bytes, source: { kind: 'message' as const, messageId: 'm' } }
  const preview = <MessageFilePreview fill file={file} mobile={mobile} onClose={() => {}} />
  await renderWithAppProviders(host, preview)
}

// Yield individual chunks from the file provider. No progress can advance while the reader has no new bytes.
function transfer(total: number) {
  let input: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start(controller) { input = controller } })
  const revision = { source: 'local', content_type: 'video/mp4', sha256: null }
  let done = 0
  resolve.mockImplementation((_ref, _actor, options: { progress?: FileProgress }) => ({
    status: 'ready', revision, dispose: async () => {},
    async *stream() {
      const reader = stream.getReader()
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) return
        done += chunk.value.byteLength
        options.progress?.(done, total)
        yield chunk.value
      }
    },
  }))
  return async (length: number) => {
    expect(stream.locked).toBe(true)
    const received = done + length
    await act(async () => { input.enqueue(new Uint8Array(length)); await until('provider emitted the bytes', () => done === received) })
  }
}

it.each([1100, 375])('reports bytes, not a guessed total, while reading a video at %ipx', async width => {
  const receive = transfer(size)
  await show(width)
  await until('slow read is visible', () => !!loading()?.textContent || !!host.container.querySelector('[role="alert"]'))
  const waiting = loading()?.textContent
  expect(bar()).toBeNull()
  await receive(512 * 1024)
  const first = loading()?.textContent
  expect(bar()?.value).toBeCloseTo(512 * 1024 / size)
  await receive(512 * 1024)
  expect(bar()?.value).toBeCloseTo(1024 * 1024 / size)
  expect.soft(waiting).toContain('3.7 MB')
  expect.soft(first).toContain('512.0 KB')
  expect(loading()?.textContent).toContain('1.0 MB / 3.7 MB')
})

it.each([1100, 375])('does not invent a percentage with no total at %ipx', async width => {
  const receive = transfer(0)
  await show(width, true, 0)
  await until('slow read is visible', () => !!loading()?.textContent || !!host.container.querySelector('[role="alert"]'))
  await receive(512 * 1024)
  expect(bar()).toBeNull()
  expect(loading()?.textContent).not.toContain('%')
  expect(loading()?.textContent).toContain('512.0 KB')
})

it.each([1100, 375])('explains a failed transfer and retries on request at %ipx', async width => {
  resolve.mockRejectedValue(Object.assign(new Error('private response'), { status: 503 }))
  await show(width, false, 0)
  const alert = () => host.container.querySelector('[role="alert"]')
  await until('automatic retries exhausted', () => !!alert())
  const reason = alert()?.textContent
  resolve.mockResolvedValue({ status: 'ready', revision: { sha256: null, content_type: 'text/plain' },
    async *stream() { yield new TextEncoder().encode('recovered') }, dispose: async () => {} })
  expect(resolve).toHaveBeenCalledTimes(4)
  await page.getByRole('button', { name: width === 375 ? '重新读取' : 'Read again' }).click()
  await until('new bytes shown', () => !!host.container.textContent?.includes('recovered'))
  expect(alert()).toBeNull()
  expect(reason).not.toContain('private response')
  expect(reason).toContain(width === 375 ? '服务暂时不可用' : 'service is temporarily unavailable')
})

it('keeps signed video playback on the range path without reporting unobserved bytes', async () => {
  const address = Promise.withResolvers<{ url: string; expiresAt: number }>()
  const release = vi.fn(async () => {})
  resolve.mockResolvedValue({ status: 'ready', revision: { source: 'managed-object', sha256: null },
    content: () => address.promise, dispose: release })
  await show(1100)
  await until('waiting for playback address', () => !!loading()?.textContent)
  const waiting = loading()?.textContent
  expect(bar()).toBeNull()
  await host.render(null)
  await act(async () => { address.resolve({ url: 'about:blank', expiresAt: Infinity }) })
  await until('late video address released', () => release.mock.calls.length === 1)
  expect(resolve).toHaveBeenCalledTimes(1)
  expect(waiting).toContain('Preparing')
  expect(waiting).not.toContain('0 B')
})

it.each(['web', 'ios'] as const)('keeps byte progress and honors external-open capability on %s', async device => {
  // Keep the visible preview layout identical so the capability, not the layout, decides the action.
  const canOpen = device === 'ios' ? iosPlatform.capabilities.externalFileOpen : webPlatform.capabilities.externalFileOpen
  expect(canOpen).toBe(device === 'web')
  externalFileOpen.value = canOpen
  const receive = transfer(size)
  await show(1100)
  const external = page.getByRole('button', { name: 'Open externally', exact: true })
  await until('slow read is visible', () => !!loading()?.textContent)
  await receive(512 * 1024)
  expect(bar()?.value).toBeCloseTo(512 * 1024 / size)
  expect(loading()?.textContent).toContain('512.0 KB')
  expect(external.elements()).toHaveLength(canOpen ? 1 : 0)
})
