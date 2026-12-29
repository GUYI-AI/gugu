import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createFileResolver, FILE_CHUNK_BYTES, type FileProgress } from '@gugu/core/shared/fileResolver'
import { cloudFileProviders } from '@gugu/core/cloud/fileProviders'
import { createBlobFileSink, type FileChunkCache } from '@gugu/core/shared/fileCache'
import { blobSha256 } from '@gugu/core/shared/fileDigest'
import { attachmentBytes } from '@/lib/attachmentBytes'
import { REMOTE_WORKSPACE_CHUNK_BYTES } from '@gugu/session-core/session-record/contract'
import { bytesToBase64 } from '@shared/lib/base64'
import { readWorkspaceFileBytes } from '@renderer/features/sessions/workspace-backend/read-workspace-bytes'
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

const readChunk = vi.hoisted(() => vi.fn())
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', async original => ({
  ...await original<object>(), workspaceRpc: () => ({ files: { readChunk } }),
}))

const resolve = vi.hoisted(() => vi.fn())
vi.mock('@/lib/fileAccess', async original => ({
  ...await original<object>(), mainKeepsFiles: true, fileReader: () => ({ accountId: 'test', actorId: 'test' }), resolveFile: resolve,
  knownFileRecord: async () => null, keptAttachmentCopy: async () => null,
  fileMetadata: async () => ({ status: 'ready', revision: { source: 'managed-object', sha256: null, file_name: 'notes.txt', content_type: 'text/plain', size_bytes: size } }),
}))

let host: ReturnType<typeof createReactHarness>
const locale = getLocaleSnapshot().preference
const loading = () => host.container.querySelector('[data-testid="message-file-preview-loading"]')
const bar = () => host.container.querySelector('progress')
const size = 3_879_731

afterEach(() => {
  host?.cleanup()
  resolve.mockReset()
  readChunk.mockReset()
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

it('says a stalled metadata read has paused without giving it a byte count', async () => {
  const opening = Promise.withResolvers<{ status: 'missing'; sha256: null }>()
  resolve.mockImplementationOnce((_ref, _actor, options: { progress: FileProgress }) => {
    options.progress(0, 0, true)
    return opening.promise
  })
  try {
    await show(1100, false, 0)
    expect(loading()?.textContent).toContain('File transfer paused')
    expect(loading()?.textContent).not.toContain('0 B')
    expect(bar()).toBeNull()
  } finally {
    await host.render(null)
    opening.resolve({ status: 'missing', sha256: null })
  }
})

it('keeps the shared quiet period and restores real progress on reopening a two-lane read', async () => {
  setLocalePreference('en-US')
  host = createReactHarness()
  const total = 12_552_583, split = 12 * FILE_CHUNK_BYTES
  const end = '--><p>end</p>'
  const bytes = new TextEncoder().encode('<p>start</p><!--'.padEnd(total - end.length, ' ') + end)
  const revision = { source: 'managed-object' as const, content_type: 'text/html', file_name: 'report.html',
    sha256: await blobSha256(new Blob([bytes])), size_bytes: total }
  const file = { kind: 'file' as const, fileName: revision.file_name, mimeType: revision.content_type, sizeBytes: total,
    source: { kind: 'message' as const, messageId: 'html' }, fileMetadata: { status: 'ready' as const, revision } }

  // Each lane stops one byte short. Only the second lane can finish a chunk before the view reopens.
  const front = Promise.withResolvers<void>(), back = Promise.withResolvers<void>()
  const lastByte = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>()
  const putting = Promise.withResolvers<void>(), commit = Promise.withResolvers<void>(), next = Promise.withResolvers<void>()
  const sign = vi.fn<typeof fetch>(async () => Response.json({ ...revision, status: 'ready', url: 'https://object.invalid/html', download_id: 'html' }))
  const object = vi.fn<typeof fetch>(async (_url, init) => {
    const range = new Headers(init?.headers).get('range')
    const second = range === `bytes=${split}-`
    if (!second && range !== `bytes=0-${split - 1}`) throw new Error('Unexpected HTML range')
    const from = second ? split : 0, to = second ? total : split, cut = from + FILE_CHUNK_BYTES - 1
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes.slice(from, cut)) },
      async pull(controller) {
        if (second) {
          back.resolve()
          await lastByte.promise
          controller.enqueue(bytes.slice(cut, cut + 1))
        } else front.resolve()
        await rest.promise
        controller.enqueue(bytes.slice(second ? cut + 1 : cut, to))
        controller.close()
      },
    }, { highWaterMark: 0 })
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${to - 1}/${total}` } })
  })
  const entries = new Map<string, Map<number, Uint8Array>>()
  let chunkWrites = 0
  const cache: FileChunkCache = {
    async get(key, index) {
      if (index === 13) next.resolve()
      return entries.get(key)?.get(index) ?? null
    },
    async put(key, index, part) {
      chunkWrites++
      if (index === 12) { putting.resolve(); await commit.promise }
      if (!entries.has(key)) entries.set(key, new Map())
      entries.get(key)!.set(index, part)
    },
    async clear(key) { entries.delete(key) },
  }
  const cloud = cloudFileProviders({
    metadata: async () => ({ ...revision, status: 'ready' }),
    endpoint: async () => ({ supabaseUrl: 'https://signer.invalid', token: 'fixture', anonKey: 'fixture', fetch: sign }),
    fetch: object, cache, sink: async size => createBlobFileSink(size),
  })
  resolve.mockImplementation(createFileResolver({ ...cloud, local: async () => null, ssh: async () => null }))
  const open = () => renderWithAppProviders(host, <MessageFilePreview fill file={file} onClose={() => {}} />)
  // Freeze the quiet period and transport deadlines. Only stream pulls and cache writes drive the assertions.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await open()
    await act(async () => { await Promise.all([front.promise, back.promise]) })
    expect(loading()?.hasAttribute('data-quiet')).toBe(true)
    expect(loading()?.textContent).toBe('')
    expect(bar()).toBeNull()
    await act(async () => { lastByte.resolve(); await putting.promise })
    expect(bar()).toBeNull()
    await act(async () => { commit.resolve(); await next.promise })
    expect(bar()?.value).toBeCloseTo(FILE_CHUNK_BYTES / total, 6)
    await host.render(null)
    await open()
    expect.soft(loading()?.textContent).toContain('512.0 KB')
    expect.soft(bar()?.value).toBeCloseTo(FILE_CHUNK_BYTES / total, 6)
    await host.render(null)
    const done = attachmentBytes(file.source, 'shown', undefined, file.fileMetadata)
    rest.resolve()
    const result = await done
    if (result.status !== 'ready') throw new Error('HTML did not finish')
    await result.acknowledged
    expect(await blobSha256(result.blob)).toBe(revision.sha256)
    expect(resolve).toHaveBeenCalledOnce()
    expect(sign).toHaveBeenCalledOnce()
    expect(object).toHaveBeenCalledTimes(2)
    expect(chunkWrites).toBe(Math.ceil(total / FILE_CHUNK_BYTES))
    expect(entries.size).toBe(0)
  } finally {
    lastByte.resolve()
    commit.resolve()
    rest.resolve()
    vi.useRealTimers()
  }
})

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
  // @@@one-retry-layer: the transfer already retried a busy server; its last word is said at once.
  await until('the transfer\'s last word is said', () => !!alert())
  const reason = alert()?.textContent
  resolve.mockResolvedValue({ status: 'ready', revision: { sha256: null, content_type: 'text/plain' },
    async *stream() { yield new TextEncoder().encode('recovered') }, dispose: async () => {} })
  expect(resolve).toHaveBeenCalledTimes(1)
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
  const external = page.getByRole('menuitem', { name: 'Open externally', exact: true })
  await until('slow read is visible', () => !!loading()?.textContent)
  await receive(512 * 1024)
  expect(bar()?.value).toBeCloseTo(512 * 1024 / size)
  expect(loading()?.textContent).toContain('512.0 KB')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await expect.element(page.getByRole('menu')).toBeVisible()
  expect(external.elements()).toHaveLength(canOpen ? 1 : 0)
})

it('ignores late workspace chunks both during backoff and after the next attempt starts', async () => {
  await page.viewport(1100, 740)
  setLocalePreference('en-US')
  host = createReactHarness()
  const bytes = new Uint8Array(REMOTE_WORKSPACE_CHUNK_BYTES)
  const first = { size: 4 * bytes.length, etag: 'v1', bytes, ms: 1 }
  const reply = { success: true, data: { size: first.size, etag: first.etag, data: bytesToBase64(bytes) } }
  const late = Promise.withResolvers<typeof reply>()
  const later = Promise.withResolvers<typeof reply>()
  readChunk.mockRejectedValueOnce(new Error('interrupted')).mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(later.promise).mockImplementation(() => new Promise(() => {}))
  const read = (progress?: FileProgress) => readWorkspaceFileBytes('p', 'w', 'plan.pdf', true,
    { reader: null, first: Promise.resolve(first) }, progress)
  const file = { kind: 'file' as const, fileName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: first.size,
    source: { kind: 'hosted' as const, key: 'plan', read } }
  await renderWithAppProviders(host, <MessageFilePreview fill file={file} onClose={() => {}} />)
  const retry = 'Trying to read the file again'
  await until('retrying', () => !!loading()?.textContent?.includes(retry))
  expect(readChunk).toHaveBeenCalledTimes(3)
  await act(async () => { late.resolve(reply) })
  const duringBackoff = loading()?.textContent
  await until('next read shows its first chunk', () => readChunk.mock.calls.length === 6 && bar()?.value === 0.25)
  await act(async () => { later.resolve(reply) })
  expect.soft(duringBackoff).toContain(retry)
  expect(bar()?.value).toBe(0.25)
})

it('shows fresh byte progress instead of the old folder error on manual retry', async () => {
  await page.viewport(375, 740)
  setLocalePreference('zh-CN')
  host = createReactHarness()
  resolve.mockRejectedValue(Object.assign(new Error('unavailable'), { status: 503 }))
  const file = { kind: 'file' as const, fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: size,
    source: { kind: 'item' as const, itemId: 'notes' } }
  await renderWithAppProviders(host, <MessageFilePreview mobile fill file={file} onClose={() => {}} />)
  const alert = () => host.container.querySelector('[role="alert"]')
  // @@@one-retry-layer: the transfer already retried a busy server; its last word is said at once.
  await until('the transfer\'s last word is said', () => !!alert())
  const receive = transfer(size)
  await page.getByRole('button', { name: '重新读取' }).click()
  await until('manual read started', () => resolve.mock.calls.length === 2)
  await receive(512 * 1024)
  expect(alert()).toBeNull()
  expect(loading()?.textContent).toContain('512.0 KB')
})
