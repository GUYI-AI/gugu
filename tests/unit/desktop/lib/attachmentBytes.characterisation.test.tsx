// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileReadRevokedError, MissingFileObjectError, type FileHandle, type FileMetadata, type FileProgress, type FileRevision } from '@gugu/core/shared/fileResolver'
import { attachmentEnvelope, attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentBytes, downloadAttachment, previewText, resolveAttachment, useAttachmentObjectUrl, videoAddress, type AttachmentVariant } from '@/lib/attachmentBytes'
import { followRendererSession } from '@/lib/replica'
import { fullKey } from '@/lib/attachmentLocalCopies'
import { lendSessionFileReader } from '@/lib/sessionFileReaders'
import { adoptSentFile, dropSentFile, forgetSentFiles, holdSentFile, sentFileOf, sentFilePreview, THUMB_GC_MS } from '@/lib/sentFileCopies'
import { createReactHarness, message } from '../../../support/testHarness'

const files = vi.hoisted(() => ({
  resolve: vi.fn(),
  reader: vi.fn(),
  signal: vi.fn(),
  cache: { match: vi.fn(), delete: vi.fn() },
  keep: vi.fn(),
  local: vi.fn(),
  localUrl: vi.fn(),
  kept: vi.fn(),
  shown: vi.fn(),
  own: vi.fn(),
  told: vi.fn(),
  save: vi.fn(),
}))
vi.mock('@/lib/fileAccess', async original => ({
  ...await original<object>(),
  attachmentCache: async () => files.cache,
  matchAttachment: files.cache.match,
  fileReader: files.reader,
  fileReadSignal: files.signal,
  mainKeepsFiles: false,
  putAttachment: files.keep,
  resolveFile: files.resolve,
  tellFileSaved: files.told,
}))
// Whoever reads is who is signed in: a save is recorded only while that account is still the one here.
vi.mock('@/lib/sessionPublication', async original => ({
  ...await original<object>(),
  getRendererSession: () => ({ user: { id: files.reader()?.accountId } }),
}))
vi.mock('@/lib/files/saveFeedback', () => ({
  saveWithFeedback: (_key: string, _name: string, _leave: object, run: (task: object) => Promise<unknown>) => run({ progress: () => {}, save: files.save }),
}))
vi.mock('@/lib/attachmentLocalCopies', async original => ({
  ...await original<object>(),
  keptAttachmentCopy: files.kept,
  localAttachmentCopy: files.local,
  localAttachmentUrl: files.localUrl,
}))
vi.mock('@gugu/core/shared/fileResolver', async original => ({
  ...await original<object>(),
  shownFileBlob: files.shown,
}))
vi.mock('@/lib/sentFileCopies', async original => ({
  ...await original<object>(),
  sentFileCopy: files.own,
}))

const source: AttachmentSource = { kind: 'attachment', attachmentId: 'photo' }
const blob = new Blob(['photo'], { type: 'image/png' })
const revision: FileRevision = {
  source: 'managed-object',
  sha256: 'a'.repeat(64),
  content_type: blob.type,
  file_name: 'photo.png',
  size_bytes: blob.size,
}
const metadata: FileMetadata = { status: 'ready', revision }
const thumbnail = new Blob(['thumb'], { type: 'image/png' })
let readerNumber = 0

function handle(): FileHandle {
  return {
    status: 'ready',
    purpose: 'file',
    reader: files.reader(),
    revision,
    read: vi.fn(),
    stream: vi.fn(),
    dispose: vi.fn(async () => {}),
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  const accountId = `attachment-reader-${++readerNumber}`
  files.reader.mockReturnValue({ accountId, actorId: accountId })
  files.signal.mockReturnValue(new AbortController().signal)
  files.kept.mockResolvedValue(null)
  files.local.mockResolvedValue(null)
  files.localUrl.mockResolvedValue(null)
})
afterEach(() => vi.unstubAllGlobals())

it('says a save made from bytes already here, and says nothing of a cancelled one or a look', async () => {
  files.cache.match.mockResolvedValue(new Response(JSON.stringify(revision)))
  files.kept.mockResolvedValue(blob)
  await attachmentBytes(source)
  expect(files.told).not.toHaveBeenCalled()
  files.save.mockResolvedValueOnce({ saved: false }).mockResolvedValueOnce({ saved: true })
  await downloadAttachment(source, 'photo.png')
  expect(files.told).not.toHaveBeenCalled()
  await downloadAttachment(source, 'photo.png')
  expect(files.told.mock.calls).toEqual([[{ attachment_id: 'photo' }, files.reader()]])
  expect(files.resolve).not.toHaveBeenCalled()
})

it('reads a session file through its lent reader even when asked for a thumbnail', async () => {
  const read = vi.fn(async () => blob)
  const release = lendSessionFileReader('session', { whole: read, chunk: vi.fn() })
  try {
    await expect(attachmentBytes({ kind: 'session-file', sessionId: 'session', path: 'notes/photo.png', sha256: revision.sha256! }, 'thumb'))
      .resolves.toMatchObject({ status: 'ready', blob, link: { file_name: 'photo.png', content_type: 'image/png', size_bytes: blob.size } })
    expect(read).toHaveBeenCalledWith('notes/photo.png')
    expect(files.resolve).not.toHaveBeenCalled()
  } finally {
    release()
  }
})

it('uses the on-device full copy for a thumbnail without resolving or reporting a new link', async () => {
  files.local.mockResolvedValue(blob)
  const onLink = vi.fn()
  await expect(attachmentBytes(source, 'thumb', onLink, metadata)).resolves.toEqual({ status: 'ready', blob, link: revision })
  expect(files.local).toHaveBeenCalledWith(revision.sha256, revision.content_type)
  expect(files.resolve).not.toHaveBeenCalled()
  expect(onLink).not.toHaveBeenCalled()
})

it('reports the preview link, reads the thumbnail, and releases the preview handle', async () => {
  const dispose = vi.fn(async () => {})
  const onLink = vi.fn()
  const content = vi.fn(async () => {
    expect(onLink).toHaveBeenCalledWith(revision)
    return thumbnail
  })
  files.resolve.mockResolvedValue({ status: 'ready', revision, content, dispose })
  await expect(attachmentBytes(source, 'thumb', onLink, metadata)).resolves.toEqual({ status: 'ready', blob: thumbnail, link: revision })
  expect(files.resolve).toHaveBeenCalledWith({ attachment_id: 'photo' }, files.reader(), expect.objectContaining({ purpose: 'preview', metadata }))
  expect(dispose).toHaveBeenCalledOnce()
})

it('releases a preview that does not contain a Blob', async () => {
  const dispose = vi.fn(async () => {})
  files.resolve.mockResolvedValue({ status: 'ready', revision, content: async () => ({ url: 'https://example.test/file', expiresAt: 1 }), dispose })
  await expect(attachmentBytes(source, 'thumb')).rejects.toThrow('Expected an image preview')
  expect(dispose).toHaveBeenCalledOnce()
})

it.each([{ sha256: 'b'.repeat(64) }, { size_bytes: 256 * 1024 + 1 }])(
  'does not open motion bytes for an unexpected original revision (%o)', async replacement => {
    const file = handle()
    files.resolve.mockResolvedValue({ ...file, revision: { ...revision, ...replacement } })
    await expect(resolveAttachment(source, { exactStickerSha: revision.sha256! })).resolves.toMatchObject({ status: 'missing' })
    expect(file.dispose).toHaveBeenCalledOnce()
    expect(file.read).not.toHaveBeenCalled()
    expect(file.stream).not.toHaveBeenCalled()
  },
)

it('returns the thumbnail that outlived the original', async () => {
  files.resolve.mockResolvedValue({ status: 'expired', sha256: null, content: async () => thumbnail })
  await expect(attachmentBytes(source, 'thumb')).resolves.toEqual({ status: 'expired', thumb: thumbnail })
})

it('serves a known original from the kept copy without signing a new read', async () => {
  files.kept.mockResolvedValue(blob)
  await expect(attachmentBytes(source, 'full', undefined, metadata)).resolves.toEqual({ status: 'ready', blob, link: revision })
  expect(files.resolve).not.toHaveBeenCalled()
})

it('rechecks the kept copy after resolve and disposes the redundant handle', async () => {
  const file = handle()
  files.resolve.mockResolvedValue(file)
  files.kept.mockResolvedValueOnce(null).mockResolvedValueOnce(blob)
  const onLink = vi.fn()
  await expect(attachmentBytes(source, 'full', onLink, metadata)).resolves.toEqual({ status: 'ready', blob, link: revision })
  expect(files.resolve).toHaveBeenCalledWith({ attachment_id: 'photo' }, files.reader(), expect.objectContaining({ lastKnown: revision }))
  expect(onLink).toHaveBeenCalledWith(revision)
  expect(file.dispose).toHaveBeenCalledOnce()
  expect(files.shown).not.toHaveBeenCalled()
})

it('shares only the same Blob and acknowledgement, and retries a failed decode', async () => {
  const body = new Blob(['one'])
  const decode = vi.spyOn(body, 'text').mockRejectedValueOnce(new Error('decode failed'))
  const ack = Promise.resolve()
  await expect(previewText(body, ack)).rejects.toThrow('decode failed')
  const first = previewText(body, ack)
  expect(previewText(body, ack)).toBe(first)
  expect(await first).toBe('one')
  expect(decode).toHaveBeenCalledTimes(2)
  expect(previewText(body, Promise.resolve())).not.toBe(first)
  expect(await previewText(new Blob(['two']), ack)).toBe('two')
  await previewText(body, ack)
  await previewText(body)
  await previewText(body)
  expect(decode).toHaveBeenCalledTimes(6)
})

it('joins a shown read and keeps its bytes only after acknowledgement', async () => {
  const file = handle()
  const server = Promise.withResolvers<void>()
  files.resolve.mockResolvedValue(file)
  files.shown.mockResolvedValue({ blob, acknowledged: server.promise })
  const first = await attachmentBytes(source, 'shown')
  const joined = await attachmentBytes(source, 'shown')
  if (first.status !== 'ready' || joined.status !== 'ready') throw new Error('Expected both reads to be ready')

  expect(first.blob).toBe(blob)
  expect(joined.acknowledged).toBe(first.acknowledged)
  expect(files.resolve).toHaveBeenCalledOnce()
  expect(files.resolve).toHaveBeenCalledWith({ attachment_id: 'photo' }, files.reader(), expect.objectContaining({ showFirst: true }))
  expect(files.keep).not.toHaveBeenCalled()
  server.resolve()
  await first.acknowledged
  expect(files.keep).toHaveBeenCalledWith(fullKey(file.reader.accountId, revision.sha256!), blob)
})

function pendingShown(link = revision) {
  const started = Promise.withResolvers<FileProgress>()
  const body = Promise.withResolvers<{ blob: Blob; acknowledged: Promise<void> }>()
  let report: FileProgress
  files.resolve.mockImplementationOnce(async (_ref, _actor, options: { progress: FileProgress }) => {
    report = options.progress
    return { ...handle(), revision: link }
  })
  files.shown.mockImplementationOnce(() => { started.resolve(report); return body.promise })
  return { started: started.promise, fail: body.reject, finish: () => body.resolve({ blob, acknowledged: Promise.resolve() }) }
}

it('replays only the latest report to another source for the same bytes before the next chunk', async () => {
  const pending = pendingShown()
  const first = attachmentBytes(source, 'shown', undefined, metadata)
  const report = await pending.started
  report(1, blob.size)
  report(2, blob.size, true)
  const late = vi.fn()
  const link = { ...revision, file_name: 'another.png' }
  const second = attachmentBytes({ kind: 'message', messageId: 'other' }, 'shown', undefined, { status: 'ready', revision: link }, late)
  const atJoin = late.mock.calls.slice()
  report(3, blob.size)
  pending.finish()
  const [a, b] = await Promise.all([first, second])
  expect(atJoin).toEqual([[2, blob.size, true]])
  expect(late.mock.calls).toEqual([[2, blob.size, true], [3, blob.size]])
  if (a.status !== 'ready' || b.status !== 'ready') throw new Error('Expected a shared read')
  expect(b.blob).toBe(a.blob)
  expect(b.acknowledged).toBe(a.acknowledged)
  expect(b.link).toBe(link)
  const warm = vi.fn()
  await attachmentBytes(source, 'shown', undefined, metadata, warm)
  report(4, blob.size)
  expect(warm).not.toHaveBeenCalled()
  expect(late).toHaveBeenCalledTimes(2)
  expect(files.resolve).toHaveBeenCalledOnce()
  expect(files.shown).toHaveBeenCalledOnce()
})

it('joins before the first byte without making up a report and preserves a stall with unknown total', async () => {
  const pending = pendingShown()
  const first = attachmentBytes(source, 'shown', undefined, metadata)
  const report = await pending.started
  const waiting = vi.fn(), late = vi.fn(), linked = vi.fn()
  const second = attachmentBytes(source, 'shown', linked, metadata, waiting)
  expect(waiting).not.toHaveBeenCalled()
  report(0, 0, true)
  const third = attachmentBytes(source, 'shown', undefined, metadata, late)
  report(2, 0)
  pending.finish()
  await Promise.all([first, second, third])
  expect(linked).toHaveBeenCalledExactlyOnceWith(revision)
  expect(waiting.mock.calls).toEqual([[0, 0, true], [2, 0]])
  expect(late.mock.calls).toEqual(waiting.mock.calls)
  expect(files.shown).toHaveBeenCalledOnce()
})

it('waits for an unknown source to resolve and releases its unused handle if the shared read fails', async () => {
  const pending = pendingShown()
  const first = attachmentBytes(source, 'shown', undefined, metadata)
  const report = await pending.started
  report(1, blob.size)
  const other = { kind: 'message' as const, messageId: 'unknown' }
  const unused = handle(), late = vi.fn()
  files.resolve.mockResolvedValueOnce({ status: 'denied', sha256: null })
  await expect(attachmentBytes(other, 'shown', undefined, undefined, late)).resolves.toMatchObject({ status: 'denied' })
  expect(late).not.toHaveBeenCalled()
  files.resolve.mockResolvedValueOnce(unused)
  const linked = Promise.withResolvers<void>()
  const second = attachmentBytes(other, 'shown', () => linked.resolve(), undefined, late)
  await linked.promise
  pending.fail(new MissingFileObjectError())
  await expect(Promise.all([first, second])).resolves.toEqual([{ status: 'missing' }, { status: 'missing' }])
  expect(late.mock.calls).toEqual([[1, blob.size]])
  expect(unused.dispose).toHaveBeenCalledOnce()
  expect(files.shown).toHaveBeenCalledOnce()
})

it('checks the read again after two cold lookups miss together', async () => {
  const a = handle(), b = handle()
  files.resolve.mockResolvedValueOnce(a).mockResolvedValueOnce(b)
  files.shown.mockResolvedValue({ blob, acknowledged: Promise.resolve() })
  const both = await Promise.all([attachmentBytes(source, 'shown', undefined, metadata), attachmentBytes(source, 'shown', undefined, metadata)])
  expect(files.resolve).toHaveBeenCalledTimes(2)
  expect(files.shown).toHaveBeenCalledOnce()
  expect(vi.mocked(a.dispose).mock.calls.length + vi.mocked(b.dispose).mock.calls.length).toBe(1)
  expect(both.every(read => read.status === 'ready')).toBe(true)
})

it.each(['account', 'revision'])('keeps a pending read separate after a change of %s', async change => {
  const old = pendingShown()
  const first = attachmentBytes(source, 'shown', undefined, metadata)
  const report = await old.started
  report(1, blob.size)
  if (change === 'account') files.reader.mockReturnValue({ accountId: 'other', actorId: 'other' })
  const next = change === 'revision' ? { ...revision, sha256: 'b'.repeat(64) } : revision
  const current = pendingShown(next)
  const progress = vi.fn()
  const second = attachmentBytes(source, 'shown', undefined, { status: 'ready', revision: next }, progress)
  const update = await current.started
  report(2, blob.size)
  update(3, blob.size)
  old.finish()
  current.finish()
  await Promise.all([first, second])
  expect(progress.mock.calls).toEqual([[3, blob.size]])
  expect(files.shown).toHaveBeenCalledTimes(2)
})

it('drops a cancelled read and ignores its late reports during a retry under the same key', async () => {
  const abort = new AbortController()
  files.signal.mockReturnValue(abort.signal)
  const old = pendingShown()
  const original = vi.fn(), joined = vi.fn()
  const first = attachmentBytes(source, 'shown', undefined, metadata, original)
  const report = await old.started
  const second = attachmentBytes(source, 'shown', undefined, metadata, joined)
  report(1, blob.size)
  abort.abort()
  report(2, blob.size)
  // The next account generation can read the same key before the old rejection arrives.
  files.signal.mockReturnValue(new AbortController().signal)
  const retry = pendingShown()
  const third = attachmentBytes(source, 'shown', undefined, metadata)
  old.fail(abort.signal.reason)
  const [update] = await Promise.all([
    Promise.race([retry.started, third.then(() => { throw new Error('Retry used the cancelled read') })]),
    expect(first).rejects.toBe(abort.signal.reason),
    expect(second).rejects.toBe(abort.signal.reason),
  ])
  const late = vi.fn()
  const fourth = attachmentBytes(source, 'shown', undefined, metadata, late)
  report(3, blob.size)
  update(4, blob.size)
  retry.finish()
  await Promise.all([third, fourth])
  expect(original.mock.calls).toEqual([[1, blob.size]])
  expect(joined.mock.calls).toEqual(original.mock.calls)
  expect(late.mock.calls).toEqual([[4, blob.size]])
  expect(files.shown).toHaveBeenCalledTimes(2)
})

it('evicts the copy and the remembered file when the shown read loses access', async () => {
  const file = handle()
  const server = Promise.withResolvers<void>()
  files.resolve.mockResolvedValue(file)
  files.shown.mockResolvedValue({ blob, acknowledged: server.promise })
  const bytes = await attachmentBytes(source, 'shown')
  if (bytes.status !== 'ready') throw new Error('Expected bytes before acknowledgement')
  const refusal = new FileReadRevokedError('access')
  server.reject(refusal)
  await expect(bytes.acknowledged).rejects.toBe(refusal)
  expect(files.cache.delete).toHaveBeenCalledWith(fullKey(file.reader.accountId, revision.sha256!))
  expect(files.cache.delete).toHaveBeenCalledWith(expect.stringContaining('/source/attachment%3Aphoto'))
  expect(files.keep).not.toHaveBeenCalled()
})

it('forgets what was known of a folder file whose content moved on, under the item and the source', async () => {
  const file = handle()
  const server = Promise.withResolvers<void>()
  files.resolve.mockResolvedValue({ ...file, revision: { ...revision, item_id: 'doc' } })
  files.shown.mockResolvedValue({ blob, acknowledged: server.promise })
  const bytes = await attachmentBytes({ kind: 'item', itemId: 'doc' }, 'shown')
  if (bytes.status !== 'ready') throw new Error('Expected bytes before acknowledgement')
  const moved = new FileReadRevokedError('revision')
  server.reject(moved)
  await expect(bytes.acknowledged).rejects.toBe(moved)
  expect(files.cache.delete).toHaveBeenCalledWith(expect.stringContaining('/source/item%3Adoc'))
})

it('maps missing objects and failed uploads to the public statuses', async () => {
  files.resolve.mockRejectedValueOnce(new MissingFileObjectError()).mockResolvedValueOnce({ status: 'failed', sha256: null })
  await expect(attachmentBytes(source)).resolves.toEqual({ status: 'missing' })
  await expect(attachmentBytes(source)).resolves.toEqual({ status: 'unsent' })
})

function View({ file = source, variant = 'full', enabled = true, given }: {
  file?: AttachmentSource; variant?: AttachmentVariant; enabled?: boolean; given?: FileMetadata
}) {
  const view = useAttachmentObjectUrl(file, variant, enabled, given, 'message')
  return <output>{view.status === 'ready' ? view.objectUrl : view.status}</output>
}

it('defers an offscreen read and revokes only the owned URL after unmounting', async () => {
  const create = vi.fn(() => 'blob:owned-photo')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  const harness = createReactHarness()
  files.kept.mockResolvedValue(blob)
  try {
    await harness.render(<View enabled={false} given={metadata} />)
    expect(harness.container.textContent).toBe('loading')
    expect(files.kept).not.toHaveBeenCalled()
    await harness.render(<View given={metadata} />)
    expect(harness.container.textContent).toBe('blob:owned-photo')
    expect(create).toHaveBeenCalledWith(blob)
    expect(revoke).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
  }
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:owned-photo')
})

it.each(['shown', 'unmounted'] as const)('keeps ownership when a decoding replacement is %s', async outcome => {
  const decoding = Promise.withResolvers<void>()
  const decode = vi.fn(() => decoding.promise)
  const revoke = vi.fn()
  vi.stubGlobal('Image', class {
    src = ''
    decode = decode
  })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:replacement')
    static revokeObjectURL = revoke
  })
  const harness = createReactHarness()
  files.kept.mockResolvedValue(blob)
  let mounted = true
  try {
    await harness.render(<View file={{ kind: 'url', url: 'blob:sender' }} />)
    expect(harness.container.textContent).toBe('blob:sender')
    await harness.render(<View given={metadata} />)
    expect(decode).toHaveBeenCalledOnce()
    expect(harness.container.textContent).toBe('blob:sender')
    if (outcome === 'unmounted') {
      harness.cleanup()
      mounted = false
    }
    expect(revoke).not.toHaveBeenCalled()
    await act(async () => { decoding.resolve() })
    if (mounted) {
      expect(harness.container.textContent).toBe('blob:replacement')
      expect(revoke).not.toHaveBeenCalled()
    }
  } finally {
    if (mounted) harness.cleanup()
  }
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:replacement')
})

it('draws a thumbnail this run already read as soon as it mounts again, at the address it was drawn at', async () => {
  vi.useFakeTimers()
  let made = 0
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => `blob:thumb-${++made}`)
    static revokeObjectURL = revoke
  })
  const file = { kind: 'item', itemId: 'seen' } as const
  const harness = createReactHarness()
  files.local.mockResolvedValue(blob)
  followRendererSession('SIGNED_IN', 'returning-reader')
  try {
    await harness.render(<View file={file} given={metadata} variant="thumb" />)
    await act(() => vi.waitFor(() => expect(harness.container.textContent).toBe('blob:thumb-1')))
    await harness.render(null)
    await vi.advanceTimersByTimeAsync(THUMB_GC_MS / 2)
    // Not yet known to be on screen, and the metadata says more than the row did: the content is the same.
    await harness.render(<View file={file} given={{ status: 'ready', revision: { ...revision, file_name: 'renamed.png' } }} variant="thumb" enabled={false} />)
    expect(harness.container.textContent).toBe('blob:thumb-1')
    expect(files.local).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(THUMB_GC_MS)
    expect(revoke).not.toHaveBeenCalled()
    await harness.render(<View file={file} given={{ status: 'denied', sha256: null }} variant="thumb" />)
    expect(harness.container.textContent).toBe('denied')
    await vi.advanceTimersByTimeAsync(THUMB_GC_MS)
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:thumb-1')
  } finally {
    harness.cleanup()
    followRendererSession('SIGNED_OUT', null)
    vi.useRealTimers()
  }
})

it('takes a kept thumbnail address down with its account', async () => {
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:mine')
    static revokeObjectURL = revoke
  })
  const harness = createReactHarness()
  files.local.mockResolvedValue(blob)
  followRendererSession('SIGNED_IN', 'leaving-reader')
  try {
    await harness.render(<View file={{ kind: 'item', itemId: 'left' }} given={metadata} variant="thumb" />)
    await act(() => vi.waitFor(() => expect(harness.container.textContent).toBe('blob:mine')))
    await harness.render(null)
    expect(revoke).not.toHaveBeenCalled()
    followRendererSession('SIGNED_OUT', null)
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:mine')
  } finally {
    harness.cleanup()
    followRendererSession('SIGNED_OUT', null)
  }
})

it('waits for a pending thumbnail when its bytes are on another device', async () => {
  const harness = createReactHarness()
  try {
    await harness.render(<View variant="thumb" given={{ status: 'pending', sha256: null }} />)
    expect(harness.container.textContent).toBe('pending')
    expect(files.resolve).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
  }
})

it('shows a pending thumbnail from this sender’s local copy', async () => {
  const create = vi.fn(() => 'blob:pending-photo')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  const harness = createReactHarness()
  files.own.mockReturnValue(blob)
  try {
    await harness.render(<View variant="thumb" given={{ status: 'pending', sha256: null }} />)
    expect(harness.container.textContent).toBe('blob:pending-photo')
    expect(create).toHaveBeenCalledWith(blob)
    expect(files.resolve).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
  }
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:pending-photo')
})

it('keeps the sent preview under its committed address until that thumbnail is unused', async () => {
  vi.useFakeTimers()
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL { static revokeObjectURL = revoke })
  const file = { kind: 'item', itemId: 'picture' } as const
  const url = 'blob:sent'
  const harness = createReactHarness()
  try {
    holdSentFile('message', blob, url)
    await harness.render(<View file={{ kind: 'url', url }} variant="thumb" />)
    expect(harness.container.textContent).toBe(url)
    await harness.render(<View file={file} given={{ status: 'pending', sha256: null }} variant="thumb" />)
    expect(harness.container.textContent).toBe(url)
    adoptSentFile('message', message({ id: 'message', file_item_id: file.itemId,
      content: attachmentEnvelope('photo.png', blob.size, blob.type) }), revision.sha256)
    await harness.render(null)
    await vi.advanceTimersByTimeAsync(30_000)
    await harness.render(<View file={file} given={metadata} variant="thumb" enabled={false} />)
    expect(harness.container.textContent).toBe(url)
    await vi.advanceTimersByTimeAsync(THUMB_GC_MS)
    expect(revoke).not.toHaveBeenCalled()
    await harness.render(<View file={file} given={{ status: 'gone', sha256: null }} variant="thumb" />)
    expect(harness.container.textContent).toBe('gone')
    await vi.advanceTimersByTimeAsync(THUMB_GC_MS)
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url)
    expect(sentFileOf('message')).toBeNull()
    expect(files.resolve).not.toHaveBeenCalled()
  } finally {
    harness.cleanup()
    forgetSentFiles()
    vi.useRealTimers()
  }
})

it('does not show the sent copy for a folder file written over since it was sent', async () => {
  const file = { kind: 'item', itemId: 'replaced' } as const
  const url = 'blob:sent-before-replace'
  const replaced: FileMetadata = { status: 'ready', revision: { ...revision, sha256: 'b'.repeat(64) } }
  const harness = createReactHarness()
  vi.stubGlobal('URL', class extends URL { static revokeObjectURL = vi.fn() })
  try {
    holdSentFile('message', blob, url)
    adoptSentFile('message', message({ id: 'message', file_item_id: file.itemId,
      content: attachmentEnvelope('photo.png', blob.size, blob.type) }), revision.sha256)
    expect(sentFilePreview(file, 'message', revision.sha256)?.file).toBe(blob)
    expect(sentFilePreview(file, 'message', replaced.revision.sha256)).toBeUndefined()
    await harness.render(<View file={file} given={metadata} variant="thumb" enabled={false} />)
    expect(harness.container.textContent).toBe(url)
    await harness.render(null)
    await harness.render(<View file={file} given={replaced} variant="thumb" enabled={false} />)
    expect(harness.container.textContent).toBe('loading')
  } finally {
    harness.cleanup()
    forgetSentFiles()
  }
})

it('keeps the sent address through the receipt and takes it down on refusal', async () => {
  const harness = createReactHarness()
  const url = 'blob:prior-to-receipt'
  const file = { kind: 'item', itemId: 'approved-file' } as const
  const reply = Promise.withResolvers<{ status: 'gone'; sha256: null }>()
  const frames: string[] = []
  function Thumbnail({ from }: { from: AttachmentSource }) {
    const view = useAttachmentObjectUrl(from, 'thumb', true, undefined, 'mine')
    frames.push(view.status === 'ready' ? (view.objectUrl === url ? 'sent' : 'other') : view.status)
    return null
  }
  vi.stubGlobal('URL', class extends URL { static revokeObjectURL = vi.fn() })
  followRendererSession('SIGNED_IN', 'local-picture-owner')
  try {
    files.resolve.mockReturnValue(reply.promise)
    holdSentFile('mine', blob, url)
    await harness.render(<Thumbnail from={{ kind: 'url', url }} />)
    adoptSentFile('mine', message({ id: 'mine', file_item_id: file.itemId,
      content: attachmentEnvelope('photo.png', blob.size, blob.type) }), revision.sha256)
    await harness.render(<Thumbnail from={file} />)
    await harness.render(null)
    await harness.render(<Thumbnail from={file} />)
    expect(new Set(frames)).toEqual(new Set(['sent']))
    expect(files.resolve).toHaveBeenCalled()
    await act(async () => { reply.resolve({ status: 'gone', sha256: null }) })
    expect(frames.at(-1)).toBe('gone')
  } finally {
    harness.cleanup()
    forgetSentFiles()
    followRendererSession('SIGNED_OUT', null)
  }
})


it('keeps a shared draft preview for each send until its own release', async () => {
  const source = { kind: 'url', url: 'blob:shared' } as const
  const releaseFirst = vi.fn(), releaseSecond = vi.fn()
  try {
    holdSentFile('one', blob, source.url, undefined, releaseFirst)
    holdSentFile('two', blob, source.url, undefined, releaseSecond)
    expect(sentFileOf('two')).toBe(blob)
    expect(sentFilePreview(source, 'two')?.messageId).toBe('two')
    dropSentFile('two')
    await vi.waitFor(() => expect(releaseSecond).toHaveBeenCalledOnce())
    expect(sentFilePreview(source)?.file).toBe(blob)
    expect(sentFilePreview(source)?.messageId).toBe('one')
    expect(releaseFirst).not.toHaveBeenCalled()
  } finally {
    forgetSentFiles()
  }
  expect(sentFilePreview(source)).toBeUndefined()
  await vi.waitFor(() => expect(releaseFirst).toHaveBeenCalledOnce())
})

// A video plays from where it can be read in ranges: this machine's copy first, else the object store's signed link
// (renewed by the player); one kept only on another machine has no such address. Each preview handle is released.
it('gives a video the address it is read from in ranges', async () => {
  const preview = (stored: FileRevision['source']) => {
    const dispose = vi.fn(async () => {})
    const content = vi.fn(async () => ({ url: `https://cdn.test/${stored}`, expiresAt: 42 }))
    files.resolve.mockResolvedValueOnce({ status: 'ready', purpose: 'preview', revision: { ...revision, source: stored, content_type: 'video/mp4' }, content, dispose })
    return { dispose, content }
  }
  const release = vi.fn(async () => {})

  const here = preview('managed-object')
  files.localUrl.mockResolvedValueOnce({ url: 'gugu-local://video', release })
  expect(await videoAddress(source)).toEqual({ videoUrl: 'gugu-local://video', expiresAt: Infinity, release })
  expect(files.localUrl).toHaveBeenLastCalledWith(revision.sha256, 'video/mp4')
  expect(here.content).not.toHaveBeenCalled()
  expect(here.dispose).toHaveBeenCalledTimes(1)

  const stored = preview('managed-object')
  const signed = await videoAddress(source)
  expect(signed).toMatchObject({ videoUrl: 'https://cdn.test/managed-object', expiresAt: 42 })
  expect(stored.dispose).not.toHaveBeenCalled()
  await expect(signed!.renew!()).resolves.toEqual({ videoUrl: 'https://cdn.test/managed-object', expiresAt: 42 })
  await signed!.release()
  expect(stored.dispose).toHaveBeenCalledTimes(1)

  const elsewhere = preview('local')
  expect(await videoAddress(source)).toBeNull()
  expect(elsewhere.content).not.toHaveBeenCalled()
  expect(elsewhere.dispose).toHaveBeenCalledTimes(1)
  expect(files.resolve).toHaveBeenCalledWith(attachmentFileRef(source), expect.anything(), expect.objectContaining({ purpose: 'preview' }))
})
