import { expect, it } from 'vitest'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'

const photo = '[附件] shot.png (image/png)\n[Size] 2048\n[Kind] image'
const path = 'review/shot.png'
const sha256 = 'a'.repeat(64)

it('prefers a valid folder version and keeps the metadata and caption on modern attachments', () => {
  const parsed = parseAttachmentContent(`${photo}\n[Caption]\n  first line\nsecond line  `, {
    id: 'message', file_item_id: 'item', file_version: 3, file_blob_id: 'blob',
    session_file: { path, sha256, session_id: 'session' },
    file_metadata: { status: 'pending', sha256: null }, image_dimensions: { width: 1200, height: 800 },
  })
  expect(parsed).toEqual({
    kind: 'image', fileName: 'shot.png', mimeType: 'image/png', sizeBytes: 2048, caption: 'first line\nsecond line',
    source: { kind: 'item', itemId: 'item', version: 3 },
    fileMetadata: { status: 'pending', sha256: null }, imageDimensions: { width: 1200, height: 800 },
  })
})

it('falls back from an invalid folder version to a direct message or session file', () => {
  expect(parseAttachmentContent(photo, {
    id: 'message', file_item_id: 'item', file_version: 0, file_blob_id: 'blob',
  })?.source).toEqual({ kind: 'message', messageId: 'message' })
  expect(parseAttachmentContent(photo, {
    file_item_id: 'item', file_version: 1.5, file_blob_id: 'blob', session_file: { path, sha256 },
  })?.source).toEqual({ kind: 'session-file', sessionId: null, path, sha256 })
  expect(parseAttachmentContent(photo, { file_item_id: 'item' })?.source).toEqual({ kind: 'gone' })
})

it('uses a legacy URL for an unsent local blob and the message address once sent', () => {
  const blobUrl = 'blob:https://example.test/preview'
  const legacy = `[附件] notes.pdf (application/pdf)\r\n[URL] ${blobUrl}\r\n[Size] 42.7\r\n[Kind] file`
  const row = { id: 'legacy-message', file_item_id: 'ignored-item', file_version: 2 }
  expect(parseAttachmentContent(legacy, { ...row, local_send_state: 'sending' })).toMatchObject({
    kind: 'file', fileName: 'notes.pdf', mimeType: 'application/pdf', sizeBytes: 43, source: { kind: 'url', url: blobUrl },
  })
  expect(parseAttachmentContent(legacy, { ...row, local_send_state: 'failed' })?.source).toEqual({ kind: 'url', url: blobUrl })
  expect(parseAttachmentContent(legacy, row)?.source).toEqual({ kind: 'message', messageId: 'legacy-message' })
  expect(parseAttachmentContent(legacy)?.source).toEqual({ kind: 'url', url: blobUrl })
})

it.each([
  photo.replace('[Size] 2048', '[Size] -1'),
  photo.replace('[Kind] image', '[Kind] audio'),
  photo.replace('[Size]', '[URL] \n[Size]'),
  `${photo}\n[Caption]\n  `,
  `${photo}\nunmarked tail`,
])('rejects a body with invalid attachment fields (%j)', content => {
  expect(parseAttachmentContent(content, { id: 'message' })).toBeNull()
})
