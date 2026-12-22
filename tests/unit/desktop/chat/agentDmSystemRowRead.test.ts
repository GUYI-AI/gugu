// An agent's DM, read from its task page: a system row no transcript item shows is read once the reader reaches it.
import { describe, expect, it } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { AgentDmReadCursor } from '@/components/chat/agent-dm-read'

const row = (id: string, seq: number, extra: Partial<MessageItem> = {}) =>
  ({ id, seq, is_mine: false, retracted_at: null, thread_root_id: null, content_type: 'text', ...extra }) as MessageItem

describe('agent DM reader and system rows', () => {
  it('reads a system row the page never shows, as the host skips it', () => {
    const added = row('added', 1, { content_type: 'system' })
    const cursor = new AgentDmReadCursor('added', 0, 1)
    cursor.ignore(['added'])
    expect(cursor.visible([], [added]).map(message => message.seq)).toEqual([1])
  })

  it('does not read past an unseen message to reach a later system row', () => {
    const post = row('post', 1)
    const deleted = row('deleted', 2, { content_type: 'system' })
    const cursor = new AgentDmReadCursor('post', 0, 1)
    cursor.ignore(['deleted'])
    expect(cursor.visible([], [post, deleted])).toEqual([])
    expect(cursor.visible(['post'], [post, deleted]).map(message => message.seq)).toEqual([1, 2])
  })

  it('still waits for an ordinary row skipped until its transcript item shows', () => {
    const post = row('post', 1)
    const cursor = new AgentDmReadCursor('post', 0, 1)
    cursor.ignore(['post'])
    expect(cursor.visible([], [post])).toEqual([])
  })
})
