import { expect, it } from 'vitest'
import { parseFileMetadata } from '../shared/fileResolver'
import { messageItemFromRow } from './messageItem'

// @@@resolve-denied - The server answers a file `denied` when it stands, in a chat the reader is in, but its message did
// not reach the reader (gugu-supabase file_resolve_as). A row carrying that answer is a readable message whose file the
// reader may not read: ❌ an unreadable row, ❌ a deleted file.
const owner = 'cc6e6aec-a4f2-4bbc-8530-ee7cb16a2065'
// An agent's whisper of a picture to someone else, as messages_view hands it to the agent's owner.
const row = {
  id: '2848b854-06fc-43fc-a61c-b15ca35a14b3', chat_id: 'b0c62fd4-11d5-4a77-acef-89b06e394179',
  sender_user_id: '08d0ab8b-e87a-44f8-8933-28b44fc08ea9', to_user_ids: ['81bfa969-dea1-4ad5-a2b4-fdfe190ea401'], is_whisper: true,
  content: '[附件] green.png (image/png)\n[Size] 73\n[Kind] image', content_type: 'attachment',
  file_blob_id: '0dc96472-1836-4624-b8e1-31ed26dc2e30', file_metadata: { status: 'denied' }, seq: 3, created_at: '2026-12-17T14:49:00.000Z',
}

it('reads a denied file answer as no access', () => {
  expect(parseFileMetadata({ status: 'denied' }, { message_id: row.id })).toEqual({ status: 'denied', sha256: null })
})

it('keeps a message whose file is denied readable', () => {
  const message = messageItemFromRow(row, owner)
  expect(message?.unreadable).toBeUndefined()
  expect(message?.file_metadata).toEqual({ status: 'denied', sha256: null })
  // A status no client knows still marks the row: it is not taken for any answer.
  expect(messageItemFromRow({ ...row, file_metadata: { status: 'mystery' } }, owner)?.unreadable).toBe('Invalid file metadata')
})
