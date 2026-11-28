// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { entityKey, lastMessageMoved, operationKeys, type ChatValue } from '../../../../apps/desktop/src/lib/chatProjectionAlgebra'

describe('a conversation row change reads only what it changed', () => {
  it('a group row change reads the row, not its preview or alias', () => {
    expect(operationKeys({ revision: '7', event: 'chat_meta_changed', chatId: 'g1', entityId: 'g1' })).toEqual([entityKey('chat', 'g1')])
  })
  it("this account's alias for the group reads only the alias", () => {
    expect(operationKeys({ revision: '8', event: 'chat_meta_changed', chatId: 'g1', entityId: null })).toEqual([entityKey('override', 'group/g1')])
  })
  it('any write to the row reads the row; its preview only when the last message moved', () => {
    expect(operationKeys({ revision: '9', event: 'chat_changed', chatId: 'g1', entityId: null })).toEqual([entityKey('chat', 'g1')])
    const row: ChatValue = { id: 'g1', public_id: 1, kind: 'group', status: 'active', name: 'a', avatar_url: null, created_at: 't0',
      last_message_at: 't1', last_message_preview: 'hi', next_message_seq: 4, pinned_message_id: null, source_chat_id: null, source_message_id: null }
    expect(lastMessageMoved(row, { ...row, name: 'b' })).toBe(false)
    expect(lastMessageMoved(row, { ...row, last_message_preview: 'hi (edited)' })).toBe(true)
    expect(lastMessageMoved(row, { ...row, next_message_seq: 5, last_message_at: 't2' })).toBe(true)
    expect(lastMessageMoved(row, { ...row, next_message_seq: 5 }), 'a whisper this viewer cannot see').toBe(false)
    expect(lastMessageMoved(undefined, row)).toBe(true)
    expect(lastMessageMoved(row, null)).toBe(false)
  })
})
