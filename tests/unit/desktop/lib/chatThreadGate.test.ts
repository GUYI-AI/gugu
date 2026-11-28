import { describe, expect, it, vi } from 'vitest'

const maybeSingle = vi.fn()
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) },
}))
const { requireThreadCapableChat } = await import('../../../../apps/desktop/src/lib/chatThreadGate')
const { noteChatKinds } = await import('../../../../apps/desktop/src/lib/chatKinds')

describe('threads are only in groups, answered from the kinds the list wrote', () => {
  it('a listed chat costs no read; an unlisted one is read once', async () => {
    noteChatKinds([{ id: 'group-1', kind: 'group' }, { id: 'dm-1', kind: 'dm' }, { id: 'topic-1', kind: 'topic' }])
    await requireThreadCapableChat('group-1', 'sendMessage')
    await expect(requireThreadCapableChat('dm-1', 'sendMessage')).rejects.toThrow('threads are only in groups')
    await expect(requireThreadCapableChat('topic-1', 'sendMessage')).rejects.toThrow('threads are only in groups')
    expect(maybeSingle).not.toHaveBeenCalled()

    maybeSingle.mockResolvedValue({ data: { kind: 'group' }, error: null })
    await requireThreadCapableChat('group-2', 'getThreadMessages')
    await requireThreadCapableChat('group-2', 'markThreadRoot')
    expect(maybeSingle).toHaveBeenCalledTimes(1)
  })
  it('a failed read fails the operation', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { message: 'offline' } })
    await expect(requireThreadCapableChat('group-3', 'getThreadMessages')).rejects.toThrow('offline')
  })
})
