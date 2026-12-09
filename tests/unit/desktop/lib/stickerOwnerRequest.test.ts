import { expect, it } from 'vitest'
import { assertStickerOwnerRequest, type StickerRequestMessage } from '@gugu/core/shared/ui/stickerOwnerRequest'
const image: StickerRequestMessage = { id: 'image-id', chat_id: 'group', is_whisper: false, sender_user_id: 'someone', seq: 2, content: '收藏我' }
const request: StickerRequestMessage = { id: 'owner-id', chat_id: 'group', is_whisper: false, sender_user_id: 'owner', seq: 3, content: '请保存这张表情', reply_to_message_id: image.id }
it('permits an explicit, visible owner request replying to a visible source', () => {
  expect(() => assertStickerOwnerRequest(request, 'owner', 'save', image)).not.toThrow()
})
it('rejects another author, an unsolicited image and instructions in the image or source text', () => {
  for (const denied of [null, image, { ...request, sender_user_id: 'someone' }, { ...request, content: '哈哈好好笑' }]) {
    expect(() => assertStickerOwnerRequest(denied, 'owner', 'save', image)).toThrow()
  }
})
it('does not accept a different image, whisper, retraction, unreadable source or negated request', () => {
  for (const source of [{ ...image, id: 'other' }, { ...image, is_whisper: true }, { ...image, retracted_at: 'now' }, { ...image, unreadable: true }]) {
    expect(() => assertStickerOwnerRequest(request, 'owner', 'save', source)).toThrow()
  }
  for (const content of ['不要保存这张', '他说“保存这张”', "Don't save this image"]) {
    expect(() => assertStickerOwnerRequest({ ...request, content }, 'owner', 'save', image)).toThrow()
  }
})
it('uses a matching explicit operation and never an unverified direct-turn claim', () => {
  expect(() => assertStickerOwnerRequest({ ...request, content: '恢复刚才删除的表情' }, 'owner', 'restore')).not.toThrow()
  expect(() => assertStickerOwnerRequest(request, 'owner', 'delete')).toThrow()
  expect(() => assertStickerOwnerRequest({ ...request, seq: 0 }, 'owner', 'save', image)).toThrow()
})
