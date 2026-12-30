import { describe, expect, it } from 'vitest'
import type { FileRevision } from '../../../../packages/core/src/shared/fileRevision'
import type { MessageItem } from '../../../../packages/core/src/shared/types/chat'
import { mergeMessagesById, shallowEqualMessage, upsertMessageById } from '../../../../packages/core/src/shared/ui/messageListModels'

const revision: FileRevision = {
  source: 'local',
  item_id: 'file',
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

describe('replaying a confirmed message', () => {
  it('keeps the stored row when merging clears an absent local send state', () => {
    const stored = attachment(revision)
    const cleared = { ...stored, local_send_state: null }
    expect(mergeMessagesById([stored], [{ ...stored }], stored.chat_id)[0]).toBe(stored)
    expect(upsertMessageById([stored], cleared)[0]).toBe(stored)
    expect(shallowEqualMessage(cleared, { ...stored, local_send_state: undefined })).toBe(true)
  })

  it('still replaces the row on failure, retry, confirmation and a changed quote', () => {
    const row = attachment(revision)
    const pending: MessageItem = { ...row, seq: -1, delivered: false, is_mine: true, local_send_state: 'sending' }
    const failed = upsertMessageById([pending], { ...pending, local_send_state: 'failed' })[0]!
    expect(failed.local_send_state).toBe('failed')
    const retry = upsertMessageById([failed], pending)[0]!
    expect(retry.local_send_state).toBe('sending')
    const confirmed = upsertMessageById([retry], { ...row, is_mine: true })[0]!
    expect(confirmed).toMatchObject({ seq: row.seq, local_send_state: null })
    const reply = { ...confirmed, reply_to_message_id: 'original', reply_to_content: 'before' }
    const edited = { ...reply, local_send_state: undefined, reply_to_content: 'after' }
    expect(mergeMessagesById([reply], [edited], row.chat_id)[0]?.reply_to_content).toBe('after')
  })
})
