import { expect, it } from 'vitest'
import { assertStickerOwnerRequest, assertStickerPanelRequest, type StickerRequestMessage } from '@gugu/core/shared/ui/stickerOwnerRequest'
const image: StickerRequestMessage = { id: 'image-id', chat_id: 'group', is_whisper: false, sender_user_id: 'someone',
  seq: 2, content: '收藏我', content_type: 'attachment', file_item_id: 'image', created_at: '2026-12-01T00:00:00Z' }
const request: StickerRequestMessage = { id: 'owner-id', chat_id: 'group', is_whisper: false, sender_user_id: 'owner',
  seq: 3, content: '把它留着', content_type: 'text', created_at: '2026-12-01T00:01:00Z' }
it.each(['收藏上面那张', '这也太好用了，留起来吧', '这张能放我库里吗？', 'Could you keep the one above?'])('accepts owner wording without a reply or keyword: %s', content => {
  expect(() => assertStickerOwnerRequest({ ...request, content }, 'owner', image)).not.toThrow()
})
it('rejects another author, an absent request and image text or caption, even in an owner image', () => {
  for (const denied of [null, { ...request, sender_user_id: 'someone' }, { ...image, sender_user_id: 'owner' }, { ...request, file_item_id: 'image' }]) {
    expect(() => assertStickerOwnerRequest(denied, 'owner', image)).toThrow()
  }
})
it('rejects different chats, newer images, whispers, retractions and hidden records', () => {
  for (const source of [{ ...image, chat_id: 'other' }, { ...image, seq: 4 }, { ...image, created_at: '2026-12-01T00:02:00Z' }, { ...image, is_whisper: true },
    { ...image, retracted_at: 'now' }, { ...image, deleted_for_me: true }, { ...image, unreadable: true }]) {
    expect(() => assertStickerOwnerRequest(request, 'owner', source)).toThrow()
  }
  for (const denied of [{ ...request, seq: 0 }, { ...request, deleted_for_me: true }, { ...request, retracted_at: 'now' }, { ...request, is_whisper: true }]) {
    expect(() => assertStickerOwnerRequest(denied, 'owner', image)).toThrow()
  }
})
it('only accepts a verifiable current panel input if the visible image already existed', () => {
  const at = Date.parse(image.created_at!)
  expect(() => assertStickerPanelRequest({ id: 'native-input', at }, image)).not.toThrow()
  for (const denied of [undefined, { id: 'native-input', at: at - 1 }, { id: 'native-input', at: NaN }]) {
    expect(() => assertStickerPanelRequest(denied, image)).toThrow()
  }
})
