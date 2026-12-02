import { describe, expect, it } from 'vitest'
import type { FileRevision } from '../../../../packages/core/src/shared/fileRevision'
import type { MessageItem } from '../../../../packages/core/src/shared/types/chat'
import { shallowEqualMessage } from '../../../../packages/core/src/shared/ui/messageListModels'

const revision: FileRevision = {
  source: 'local',
  item_id: 'file',
  version: 2,
  chat_id: 'chat',
  file_name: 'summary.txt',
  content_type: 'text/plain',
  size_bytes: 64,
  sha256: 'a'.repeat(64),
  host_device_id: 'device',
  host_online: true,
  relative_path: 'notes/summary.txt',
}

function attachment(fileRevision: FileRevision): MessageItem {
  return {
    id: 'message',
    chat_id: 'chat',
    sender_user_id: 'sender',
    to_user_ids: null,
    is_whisper: false,
    seq: 1,
    content: '',
    content_type: 'attachment',
    reply_to_message_id: null,
    thread_root_id: null,
    is_thread_root: false,
    retracted_at: null,
    created_at: '2026-06-01T00:00:00.000Z',
    reactions: [],
    is_mine: false,
    delivered: true,
    delivery_status: null,
    file_metadata: { status: 'ready', revision: fileRevision },
  }
}

describe('attachment equality in message lists', () => {
  it('treats equivalent file revisions as equal and refreshes rows when host or bytes change', () => {
    const original = attachment(revision)
    expect(shallowEqualMessage(original, attachment({ ...revision }))).toBe(true)
    expect(shallowEqualMessage(original, attachment({ ...revision, host_online: false }))).toBe(false)
    expect(shallowEqualMessage(original, attachment({ ...revision, sha256: 'b'.repeat(64) }))).toBe(false)
  })

  it('compares the values and source order of workspace metadata', () => {
    const workspace: NonNullable<FileRevision['workspace']> = {
      path: 'notes/summary.txt', parent_id: null, created_at: null, updated_at: null, created_by: null,
      source_message_ids: ['source-1', 'source-2'],
    }
    const original = attachment({ ...revision, workspace })
    expect(shallowEqualMessage(original, attachment({
      ...revision, workspace: { ...workspace, source_message_ids: [...workspace.source_message_ids] },
    }))).toBe(true)
    expect(shallowEqualMessage(original, attachment({
      ...revision, workspace: { ...workspace, source_message_ids: [...workspace.source_message_ids].reverse() },
    }))).toBe(false)
    expect(shallowEqualMessage(original, attachment(revision))).toBe(false)
  })
})
