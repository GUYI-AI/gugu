import { expect, it } from 'vitest'
import { parseFileMetadata } from '../shared/fileResolver'
import { messageItemFromRow } from './messageItem'

// @@@resolve-denied - The server answers a file `denied` when it stands, in a chat the reader is in, but its message did
// not reach the reader (gugu-supabase file_resolve_as). A row carrying that answer is a readable message whose file the
// reader may not read: ❌ an unreadable row, ❌ a deleted file.
const reader = '11111111-1111-4111-8111-111111111111'
// A whisper of a picture between two others, as messages_view hands it to a member it did not reach.
const row = {
  id: '22222222-2222-4222-8222-222222222222', chat_id: '33333333-3333-4333-8333-333333333333',
  sender_user_id: '44444444-4444-4444-8444-444444444444', to_user_ids: ['55555555-5555-4555-8555-555555555555'], is_whisper: true,
  content: '[附件] green.png (image/png)\n[Size] 73\n[Kind] image', content_type: 'attachment',
  file_blob_id: '66666666-6666-4666-8666-666666666666', file_metadata: { status: 'denied' }, seq: 3, created_at: '2026-12-17T14:49:00.000Z',
}

it('reads a denied file answer as no access', () => {
  expect(parseFileMetadata({ status: 'denied' }, { message_id: row.id })).toEqual({ status: 'denied', sha256: null })
})

it('keeps a message whose file is denied readable', () => {
  const message = messageItemFromRow(row, reader)
  expect(message?.unreadable).toBeUndefined()
  expect(message?.file_metadata).toEqual({ status: 'denied', sha256: null })
  // A status no client knows still marks the row: it is not taken for any answer.
  expect(messageItemFromRow({ ...row, file_metadata: { status: 'mystery' } }, reader)?.unreadable).toBe('Invalid file metadata')
})
