// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { entityKey, operationKeys } from '../../../../apps/desktop/src/lib/chatProjectionAlgebra'

describe('chat_meta_changed names only what it changed', () => {
  it('a group row change reads the row, not its preview or alias', () => {
    expect(operationKeys({ revision: '7', event: 'chat_meta_changed', chatId: 'g1', entityId: 'g1' })).toEqual([entityKey('chat', 'g1')])
  })
  it("this account's alias for the group reads only the alias", () => {
    expect(operationKeys({ revision: '8', event: 'chat_meta_changed', chatId: 'g1', entityId: null })).toEqual([entityKey('override', 'group/g1')])
  })
})
