import { beforeEach, expect, it, vi } from 'vitest'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { readStickerSource, recheckStickerSource } from '@/lib/stickers/stickerSourceRepository'
import { mayCopyChatSticker, stickerSourceIsEligible } from '@/lib/stickers/stickerLibraryModels'
import { MAX_FILE_BYTES } from '@/lib/stickers/customStickerImage'

const { resolve, blob, metadata } = vi.hoisted(() => ({ resolve: vi.fn(), blob: vi.fn(), metadata: vi.fn() }))
vi.mock('@/lib/attachmentBytes', () => ({ resolveAttachment: resolve }))
vi.mock('@/lib/fileAccess', () => ({ freshFileMetadata: metadata }))
vi.mock('@gugu/core/shared/fileResolver', () => ({ fileBlob: blob }))
vi.mock('@/lib/stickers/stickerLibraryRepository', () => ({ stickerOwnerSignal: (_owner: string, signal: AbortSignal) => signal }))

const anchor = { messageId: 'authorized-message', chatId: 'source-room' }
const source = { kind: 'item', itemId: 'group-file' } as const
const meta: ParsedAttachment = { kind: 'image', source, fileName: 'picture.png', mimeType: 'image/png', sizeBytes: 100 }
const record = { status: 'ready', revision: {
  file_name: 'renamed.png', sha256: 'original-sha', size_bytes: 3, source: 'managed-object',
  chat_id: anchor.chatId, item_id: source.itemId,
} }
const signal = new AbortController().signal
beforeEach(() => { resolve.mockReset(); blob.mockReset(); metadata.mockReset().mockResolvedValue(record) })

it('keeps the shortcut off by default and excludes unsent, withdrawn and restricted timeline scopes even when enabled', () => {
  for (const flag of [undefined, false, 'false', 1, 'true', '0']) expect(mayCopyChatSticker(flag, { seq: 1, retracted_at: null }, false)).toBe(false)
  expect(mayCopyChatSticker('1', { seq: 1, retracted_at: null }, false)).toBe(true)
  for (const fact of [
    { seq: 0 },
    { seq: 1, retracted_at: '2026-01-02T03:04:05Z' },
    { seq: 1, is_whisper: true },
    { seq: 1, thread_root_id: 'private-topic' },
    { seq: 1, unreadable: 'withheld' },
  ]) expect(mayCopyChatSticker('1', { retracted_at: null, ...fact }, false)).toBe(false)
  expect(mayCopyChatSticker('1', { seq: 1, retracted_at: null }, true)).toBe(false)
})

it('accepts only ordinary managed image items, not URLs, sealed attachments, or task paths', async () => {
  expect(stickerSourceIsEligible(meta)).toBe(true)
  for (const unsupported of [
    { kind: 'url', url: 'https://external.invalid/img.png' }, { kind: 'session-file', sessionId: null, path: 'image.png', sha256: 'unknown' },
    { kind: 'gone' }, { kind: 'message', messageId: 'sealed-message' }, { kind: 'attachment', attachmentId: 'agent-file' },
  ] as const) {
    const data = { ...meta, source: unsupported }
    expect(stickerSourceIsEligible(data)).toBe(false)
    await expect(readStickerSource('alice', anchor, data, signal)).rejects.toMatchObject({ code: 'gone' })
  }
  expect(resolve).not.toHaveBeenCalled()
  expect(metadata).not.toHaveBeenCalled()
})

it('uses live authorized original size and never opens bytes of a too-large revision', async () => {
  const oversized = { ...record, revision: { ...record.revision, size_bytes: MAX_FILE_BYTES + 1 } }
  metadata.mockResolvedValue(oversized)
  await expect(readStickerSource('alice', anchor, meta, signal)).rejects.toMatchObject({ code: 'size' })
  expect(metadata).toHaveBeenCalledWith({ message_id: anchor.messageId }, signal)
  expect(metadata).toHaveBeenCalledWith({ item_id: source.itemId }, signal)
  expect(resolve).not.toHaveBeenCalled()
  expect(blob).not.toHaveBeenCalled()
})

it('requires both exact refs to agree on the source chat, item and byte stamp', async () => {
  for (const different of [
    { status: 'gone' }, { ...record, revision: { ...record.revision, sha256: 'another-file' } },
    { ...record, revision: { ...record.revision, item_id: 'another-item' } },
    { ...record, revision: { ...record.revision, chat_id: 'another-room' } },
    { ...record, revision: { ...record.revision, source: 'local' } },
  ]) {
    metadata.mockResolvedValueOnce(different).mockResolvedValueOnce(record)
    await expect(readStickerSource('alice', anchor, meta, signal)).rejects.toMatchObject({ code: 'sourceChanged' })
  }
  expect(resolve).not.toHaveBeenCalled()
})

it('previews the authorized source and vetoes copying after revocation or replacement at confirmation', async () => {
  resolve.mockResolvedValueOnce(record)
  blob.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }))
  const snapshot = await readStickerSource('alice', anchor, meta, signal)
  expect(snapshot.file.name).toBe('renamed.png')
  expect(snapshot.file.size).toBe(3)
  metadata.mockResolvedValueOnce({ status: 'expired' }).mockResolvedValueOnce(record)
  await expect(recheckStickerSource('alice', anchor, meta, snapshot.stamp, signal)).rejects.toMatchObject({ code: 'sourceChanged' })
  const newRevision = { ...record, revision: { ...record.revision, sha256: 'changed-sha' } }
  metadata.mockResolvedValueOnce(newRevision).mockResolvedValueOnce(newRevision)
  await expect(recheckStickerSource('alice', anchor, meta, snapshot.stamp, signal)).rejects.toMatchObject({ code: 'sourceChanged' })
  await expect(recheckStickerSource('alice', anchor, meta, snapshot.stamp, signal)).resolves.toBeUndefined()
  expect(blob).toHaveBeenCalledTimes(1)
})
