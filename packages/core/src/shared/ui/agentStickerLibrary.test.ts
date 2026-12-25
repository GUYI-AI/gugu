import { describe, expect, it } from 'vitest'
import { stickerNameForSend, withoutUnsetSendOptions } from './agentStickerLibrary'
import { resolveStickerReuse } from './stickerExpressions'

// The call GPT-6 Luna sent 100 times on an Android phone (gugu-dev#3034): every optional field filled in.
const lunaCall = {
  chat_id: '254690', text: '在', reply_to_message_id: 'msg:99d84be6-8c59-4f2d-b0a9-37b06e022f6f', to_user_ids: [], whisper: false,
  file_name: '', file_path: '', files: [{ file_name: '', file_path: '', mime_type: '' }, { file_name: '', file_path: '', mime_type: '' }],
  folder: '', mime_type: '', read_only: false,
}

describe('message_send options a model left empty', () => {
  it('are not given: a text reply with placeholder file and whisper fields is a text reply', () => {
    const args = withoutUnsetSendOptions(lunaCall)
    expect(args).toEqual({ chat_id: '254690', text: '在', reply_to_message_id: lunaCall.reply_to_message_id, to_user_ids: [], whisper: false, folder: '' })
    expect(stickerNameForSend(args)).toBeUndefined()
    expect(resolveStickerReuse(args)).toBeUndefined()
  })

  it('keeps to_user_ids [] (addresses no one), whisper false (publishes), folder "" (the top) and every option that has a value', () => {
    expect(withoutUnsetSendOptions({ chat_id: 'c', whisper: false, folder: '' })).toEqual({ chat_id: 'c', whisper: false, folder: '' })
    const given = { chat_id: 'c', to_user_ids: [], whisper: true, file_path: '/a.png', files: [{ file_path: '/b.png', file_name: '' }], read_only: true }
    expect(withoutUnsetSendOptions(given)).toEqual(given)
  })

  it('a refusal names the fields that conflict, so the model can drop them', () => {
    const args = withoutUnsetSendOptions({ ...lunaCall, sticker_name: 'x', reuse_sticker_from: 'x' })
    expect(() => stickerNameForSend(args)).toThrow(/also gave reuse_sticker_from\. To send text, leave out sticker_name and reuse_sticker_from/)
    expect(() => resolveStickerReuse({ ...args, sticker_name: undefined })).toThrow(/also gave reply_to_message_id\. To send text, leave out reuse_sticker_from/)
  })
})
