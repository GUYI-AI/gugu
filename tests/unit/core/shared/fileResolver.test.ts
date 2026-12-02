import { describe, expect, it, vi } from 'vitest'
import {
  createFileResolver, parseFileMetadata, requireFileRevision,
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
  temporary: vi.fn(async () => { throw new Error('Temporary transfer was requested unexpectedly') }),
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

  it('requires a complete project binding for a local revision', () => {
    const local: FileRevision = {
      ...revision,
      source: 'local',
      host_account_id: 'reader-account',
      host_project_id: 'project',
      host_device_id: 'device',
      relative_path: 'images/sample.png',
    }
    expect(() => requireFileRevision(local)).not.toThrow()
    expect(() => requireFileRevision({ ...local, host_project_id: undefined })).toThrow('Invalid local file revision')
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
