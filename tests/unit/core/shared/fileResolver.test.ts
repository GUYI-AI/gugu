import { describe, expect, it, vi } from 'vitest'
import {
  createFileResolver, FileNotUploadedError, parseFileMetadata, requireFileRevision,
  type FileProviders, type FileRevision,
} from '@gugu/core/shared/fileResolver'

const actor = { accountId: 'reader-account', actorId: 'reader-agent' }
const ref = { item_id: 'item' }
const revision: FileRevision = {
  source: 'managed-object',
  item_id: ref.item_id,
  file_name: 'sample.png',
  content_type: 'image/png',
  size_bytes: 3,
  sha256: 'a'.repeat(64),
}

const providers = (overrides: Partial<FileProviders> = {}): FileProviders => ({
  local: vi.fn(async () => null),
  metadata: vi.fn(async () => ({ status: 'ready' as const, revision })),
  managed: vi.fn(async () => { throw new Error('Original bytes were requested unexpectedly') }),
  ssh: vi.fn(async () => null),
  requestUpload: vi.fn(async () => { throw new Error('An upload was requested unexpectedly') }),
  ...overrides,
})

describe('file metadata', () => {
  it('distinguishes a pending upload from a failed or missing object', () => {
    const missing = { status: 'missing', code: 'object_not_found', sha256: revision.sha256 }
    expect(parseFileMetadata({ ...missing, upload: 'pending', width: 32, height: 24 }))
      .toEqual({ status: 'pending', sha256: null, width: 32, height: 24 })
    expect(parseFileMetadata({ ...missing, upload: 'pending', width: 32, height: 0 }))
      .toEqual({ status: 'pending', sha256: null })
    expect(parseFileMetadata({ ...missing, upload: 'failed' })).toEqual({ status: 'failed', sha256: null })
    expect(parseFileMetadata(missing)).toEqual({ status: 'missing', sha256: revision.sha256 })
  })

  it('keeps the update stamp and the read-only flag on an item reference', () => {
    const updatedAt = '2026-01-01T00:00:00.123456Z'
    const ready = { ...revision, status: 'ready', updated_at: updatedAt }
    expect(parseFileMetadata(ready, ref)).toMatchObject({ status: 'ready', revision: { updated_at: updatedAt } })
    expect(parseFileMetadata({ ...ready, read_only: true }, ref)).toMatchObject({ status: 'ready', revision: { read_only: true } })
    expect(parseFileMetadata({ ...ready, version: 1 }, ref)).not.toHaveProperty('revision.version')
    expect(parseFileMetadata(ready, { message_id: 'message' })).not.toHaveProperty('revision.updated_at')
    expect(() => parseFileMetadata({ ...ready, sha256: '' }, ref)).toThrow('Invalid file revision')
  })

  it('requires a complete place on its device for a local revision: the device, its project, and an absolute root if any', () => {
    const local: FileRevision = {
      ...revision,
      source: 'local',
      host_account_id: 'reader-account',
      host_device_id: 'device',
      host_project_id: 'project',
      host_root: '/home/me/project',
      relative_path: 'images/sample.png',
    }
    expect(() => requireFileRevision(local)).not.toThrow()
    // Another account is not told the root; the holder may not know it.
    expect(() => requireFileRevision({ ...local, host_root: null })).not.toThrow()
    expect(() => requireFileRevision({ ...local, host_root: 'C:\\Users\\me\\project' })).not.toThrow()
    expect(() => requireFileRevision({ ...local, host_project_id: 'device-store', host_root: null })).not.toThrow()
    expect(() => requireFileRevision({ ...local, host_project_id: 'device-store' })).toThrow('Invalid local file revision')
    expect(() => requireFileRevision({ ...local, host_root: 'project' })).toThrow('Invalid local file revision')
    expect(() => requireFileRevision({ ...local, host_project_id: undefined })).toThrow('Invalid local file revision')
    expect(() => requireFileRevision({ ...local, host_device_id: undefined })).toThrow('Invalid local file revision')
    expect(() => requireFileRevision({ ...local, size_bytes: -1 })).toThrow('Invalid file range')
  })
})

describe('file resolver handles', () => {
  it('loads an expired preview on demand through the preview provider', async () => {
    const thumbnail = { sha256: 'b'.repeat(64), size_bytes: 2, content_type: 'image/png' }
    const blob = new Blob(['ok'], { type: thumbnail.content_type })
    const expiredPreview = vi.fn(async () => blob)
    const source = providers({ expiredPreview })
    const result = await createFileResolver(source)(ref, actor, {
      purpose: 'preview',
      metadata: { status: 'expired', sha256: revision.sha256, preview: thumbnail },
    })

    expect(result.status).toBe('expired')
    if (result.status !== 'expired') throw new Error('Expected expired preview')
    expect(expiredPreview).not.toHaveBeenCalled()
    expect(source.metadata).not.toHaveBeenCalled()
    await expect(result.content?.()).resolves.toBe(blob)
    expect(expiredPreview).toHaveBeenCalledExactlyOnceWith(thumbnail, expect.objectContaining({ ref, actor }))
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('reuses the image preview and requests a fresh managed video URL', async () => {
    const preview = vi.fn(async () => ({ url: 'https://example.test/lease', expiresAt: 10 }))
    const source = providers({ preview })
    const resolve = createFileResolver(source)
    const image = await resolve(ref, actor, { purpose: 'preview', metadata: { status: 'ready', revision } })
    const video = await resolve(ref, actor, {
      purpose: 'preview',
      metadata: { status: 'ready', revision: { ...revision, content_type: 'video/mp4' } },
    })

    if (image.status !== 'ready' || video.status !== 'ready') throw new Error('Expected ready previews')
    expect(preview).not.toHaveBeenCalled()
    expect(image.content()).toBe(image.content())
    await image.content()
    await video.content()
    await video.content()
    expect(preview).toHaveBeenCalledTimes(3)
    await image.dispose()
    await video.dispose()
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('disposes the file handle even when saving fails', async () => {
    const failure = new Error('Target went away during save')
    const saveTo = vi.fn(async () => { throw failure })
    const source = providers({ saveTo })
    const file = await createFileResolver(source)(ref, actor)

    if (file.status !== 'ready') throw new Error('Expected a ready file')
    await expect(file.saveTo?.('/exports', 'sample.png', true)).rejects.toBe(failure)
    expect(saveTo).toHaveBeenCalledExactlyOnceWith(revision, expect.objectContaining({ ref, actor }), '/exports', 'sample.png', true)
    await expect(file.read(0, 1)).rejects.toThrow('File handle is disposed')
    expect(source.managed).not.toHaveBeenCalled()
  })
})

describe('a file kept on a device: here, then over its SSH link, then asked of its device', () => {
  const content = new Uint8Array([1, 2, 3])
  const sha = '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'
  const kept: FileRevision = { ...revision, sha256: sha, source: 'local', host_account_id: 'reader-account', host_device_id: 'studio',
    host_project_id: 'project', host_root: '/srv/project', relative_path: 'sample.png', host_label: 'Studio', host_online: true }
  const stored: FileRevision = { ...kept, source: 'managed-object' }
  const bytes = () => ({ size: content.length, read: async (offset: number, length: number) => content.subarray(offset, offset + length), dispose: async () => {} })
  const read = async (source: FileProviders, reader = actor) => {
    const file = await createFileResolver(source)(ref, reader)
    if (file.status !== 'ready') throw new Error('Expected a ready file')
    try { return await file.read(0, content.length) } finally { await file.dispose() }
  }

  it('reads this device\'s own copy first, and asks nothing else', async () => {
    const local = vi.fn(async (_context: unknown, authorized?: FileRevision) => authorized ? { revision: kept, open: async () => bytes() } : null)
    const source = providers({ local, metadata: vi.fn(async () => ({ status: 'ready' as const, revision: kept })) })
    expect(await read(source)).toEqual(content)
    expect(source.ssh).not.toHaveBeenCalled(); expect(source.requestUpload).not.toHaveBeenCalled(); expect(source.managed).not.toHaveBeenCalled()
  })

  it('reads over this account\'s own SSH link next, as the account, and asks nothing of the cloud', async () => {
    const ssh = vi.fn(async () => bytes())
    const source = providers({ ssh, metadata: vi.fn(async () => ({ status: 'ready' as const, revision: kept })) })
    expect(await read(source)).toEqual(content)
    expect(ssh).toHaveBeenCalledWith(kept, expect.objectContaining({ actor: { accountId: 'reader-account', actorId: 'reader-account' }, reader: actor }))
    expect(source.requestUpload).not.toHaveBeenCalled(); expect(source.managed).not.toHaveBeenCalled()
  })

  it('with no SSH link, asks the device to upload it, waits until it is stored, and reads the stored object', async () => {
    const metadata = vi.fn(async () => ({ status: 'ready' as const, revision: stored }))
      .mockResolvedValueOnce({ status: 'ready', revision: kept })
      .mockResolvedValueOnce({ status: 'ready', revision: kept })
    const requestUpload = vi.fn(async () => ({ status: 'requested' as const }))
    const managed = vi.fn(async () => bytes())
    const source = providers({ metadata, requestUpload, managed })
    expect(await read(source)).toEqual(content)
    expect(source.ssh).toHaveBeenCalledOnce()
    expect(requestUpload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref, actor }))
    expect(managed).toHaveBeenCalledExactlyOnceWith(stored, expect.objectContaining({ ref, actor }))
  })

  it('another account\'s device is never read here or over SSH: it is asked for at once', async () => {
    const theirs = { ...kept, host_account_id: 'someone-else' }
    const metadata = vi.fn<FileProviders['metadata']>(async () => ({ status: 'ready', revision: { ...theirs, source: 'managed-object' } }))
      .mockResolvedValueOnce({ status: 'ready', revision: theirs })
    const source = providers({ metadata, requestUpload: vi.fn(async () => ({ status: 'requested' as const })), managed: vi.fn(async () => bytes()) })
    expect(await read(source)).toEqual(content)
    expect(source.local).not.toHaveBeenCalled(); expect(source.ssh).not.toHaveBeenCalled()
  })

  it('a kept file with a cloud copy is still read over this account\'s SSH link first, as the device keeps it', async () => {
    const ssh = vi.fn(async () => bytes())
    const source = providers({ ssh, metadata: vi.fn(async () => ({ status: 'ready' as const, revision: stored })) })
    expect(await read(source)).toEqual(content)
    expect(source.local).toHaveBeenCalledWith(expect.anything(), kept)
    expect(ssh).toHaveBeenCalledWith(kept, expect.objectContaining({ actor: { accountId: 'reader-account', actorId: 'reader-account' } }))
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('a kept file with a cloud copy and no SSH link downloads the copy, asking nothing of its device', async () => {
    const managed = vi.fn(async () => bytes())
    const source = providers({ managed, metadata: vi.fn(async () => ({ status: 'ready' as const, revision: stored })) })
    expect(await read(source)).toEqual(content)
    expect(source.ssh).toHaveBeenCalledOnce()
    expect(source.requestUpload).not.toHaveBeenCalled()
    expect(managed).toHaveBeenCalledExactlyOnceWith(stored, expect.anything())
  })

  it('another account reads the cloud copy of a kept file at once', async () => {
    const theirs = { ...stored, host_account_id: 'someone-else' }
    const source = providers({ metadata: vi.fn(async () => ({ status: 'ready' as const, revision: theirs })), managed: vi.fn(async () => bytes()) })
    expect(await read(source)).toEqual(content)
    expect(source.local).not.toHaveBeenCalled(); expect(source.ssh).not.toHaveBeenCalled(); expect(source.requestUpload).not.toHaveBeenCalled()
  })

  it('says the device is offline, by its name, when the server answers so, and reads nothing', async () => {
    const source = providers({ metadata: vi.fn(async () => ({ status: 'ready' as const, revision: kept })),
      requestUpload: vi.fn(async () => ({ status: 'offline' as const, host_label: 'Studio' })) })
    await expect(read(source)).rejects.toMatchObject({ message: 'The file is on Studio, which is offline.', code: 'host_offline' })
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('stops waiting, saying so, when the device goes offline before it uploaded the file', async () => {
    const metadata = vi.fn<FileProviders['metadata']>(async () => ({ status: 'ready', revision: { ...kept, host_online: false } }))
      .mockResolvedValueOnce({ status: 'ready', revision: kept })
    const source = providers({ metadata, requestUpload: vi.fn(async () => ({ status: 'requested' as const })) })
    await expect(read(source)).rejects.toThrow('The file is on Studio, which is offline.')
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('a file the server answers as already stored is read at once, with no wait', async () => {
    const source = providers({ metadata: vi.fn(async () => ({ status: 'ready' as const, revision: kept })),
      requestUpload: vi.fn(async () => ({ status: 'answered' as const, file: { status: 'ready' as const, revision: stored } })),
      managed: vi.fn(async () => bytes()) })
    expect(await read(source)).toEqual(content)
    expect(source.metadata).toHaveBeenCalledOnce()
    expect(source.managed).toHaveBeenCalledExactlyOnceWith(stored, expect.anything())
  })

  it('a stored file whose download says it is on a device again (pending) is waited for, not refused', async () => {
    const managed = vi.fn(async () => bytes()).mockRejectedValueOnce(new FileNotUploadedError())
    const source = providers({ metadata: vi.fn(async () => ({ status: 'ready' as const, revision: stored })),
      requestUpload: vi.fn(async () => ({ status: 'answered' as const, file: { status: 'ready' as const, revision: stored } })), managed })
    expect(await read(source)).toEqual(content)
    expect(source.requestUpload).toHaveBeenCalledOnce()
    expect(managed).toHaveBeenCalledTimes(2)
  })

  it('asks again only every 30 seconds while it waits, so a device that missed the ask hears it once more', async () => {
    vi.useFakeTimers()
    try {
      let reads = 0
      const metadata = vi.fn(async () => ({ status: 'ready' as const, revision: ++reads < 12 ? kept : stored }))
      const requestUpload = vi.fn(async () => ({ status: 'requested' as const }))
      const reading = read(providers({ metadata, requestUpload, managed: vi.fn(async () => bytes()) }))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await reading).toEqual(content)
      // Asked at the start and once more past 30 s; it was stored before a third ask was due.
      expect(requestUpload).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('a file too large to upload is refused loudly, with the server\'s code', async () => {
    const tooLarge = Object.assign(new Error('File is 9 bytes; an upload carries at most 8 bytes'), { code: 'file_transfer_too_large' })
    const source = providers({ metadata: vi.fn(async () => ({ status: 'ready' as const, revision: kept })), requestUpload: vi.fn(async () => { throw tooLarge }) })
    await expect(read(source)).rejects.toBe(tooLarge)
    expect(source.managed).not.toHaveBeenCalled()
  })

  it('a file that changed or went while its device was asked is refused, not read', async () => {
    const metadata = vi.fn<FileProviders['metadata']>(async () => ({ status: 'ready', revision: { ...stored, sha256: 'c'.repeat(64) } }))
      .mockResolvedValueOnce({ status: 'ready', revision: kept })
    const source = providers({ metadata, requestUpload: vi.fn(async () => ({ status: 'requested' as const })) })
    await expect(read(source)).rejects.toMatchObject({ reason: 'revision' })
    expect(source.managed).not.toHaveBeenCalled()
  })
})
