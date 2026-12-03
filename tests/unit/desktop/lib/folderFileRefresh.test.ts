// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { sourceKeyOf } from '@/lib/attachmentBytes'
import { attachmentState, refreshFolderFiles } from '@/lib/attachmentState'
import { followRendererSession } from '@/lib/replica'

const reads = vi.hoisted(() => ({ metadata: vi.fn(), links: vi.fn() }))
vi.mock('@/lib/attachmentBytes', async original => ({ ...await original<object>(), attachmentMetadata: reads.metadata }))
vi.mock('@/lib/fileMetadataReplica', () => ({ chatFileMetadata: { refresh: reads.links } }))

const item: AttachmentSource = { kind: 'item', itemId: 'notes' }
// A message about the same folder file: its read names the item.
const message: AttachmentSource = { kind: 'message', messageId: 'sent-notes' }
const other: AttachmentSource = { kind: 'message', messageId: 'other' }
const notes = (size_bytes: number): FileMetadata => ({ status: 'ready', revision: { source: 'live-document', item_id: 'notes', file_name: 'notes.md', content_type: 'text/markdown',
  size_bytes, sha256: size_bytes.toString(16).padStart(64, '0') } })
const unrelated: FileMetadata = { status: 'ready', revision: { source: 'managed-object', item_id: 'minutes', file_name: 'minutes.pdf', content_type: 'application/pdf', size_bytes: 808, sha256: 'c'.repeat(64) } }
const size = (source: AttachmentSource) => {
  const value = attachmentState.peekValue(sourceKeyOf(source), source)
  return value?.status === 'ready' ? value.revision.size_bytes : null
}

beforeEach(() => {
  vi.resetAllMocks()
  reads.links.mockResolvedValue(undefined)
  followRendererSession('SIGNED_IN', 'reader')
})
afterEach(() => followRendererSession('SIGNED_OUT', null))

it('reads a card again when its folder file changes: by its item, and by the message its last read named it under', async () => {
  let now = 12
  reads.metadata.mockImplementation(async (source: AttachmentSource) => source.kind === 'message' && source.messageId === 'other' ? unrelated : notes(now))
  const shown = [item, message, other].map(source => attachmentState.hold(sourceKeyOf(source), source))
  try {
    await vi.waitFor(() => expect([size(item), size(message), size(other)]).toEqual([12, 12, 808]))
    reads.metadata.mockClear()
    now = 2048
    await refreshFolderFiles(['notes'])
    expect([size(item), size(message)]).toEqual([2048, 2048])
    expect(reads.metadata).toHaveBeenCalledTimes(2)
    expect(reads.metadata).not.toHaveBeenCalledWith(other)
    // A link to the file (its pill) reads it again too.
    expect(reads.links).toHaveBeenCalledExactlyOnceWith('notes')
  } finally { shown.forEach(release => release()) }
})
