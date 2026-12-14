// @vitest-environment jsdom
// @@@watched-topic — a topic I read without a seat is kept by its group's head channel (@@@topic-lines), not the log.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn(async () => undefined) }))
const topic = { id: 't-1', kind: 'topic', source_chat_id: 'g-1', name: 'plan' } as ChatItem
vi.mock('../../../../apps/desktop/src/lib/readableTopic', () => ({ readableTopic: { refresh } }))
vi.mock('../../../../apps/desktop/src/lib/replica', () => ({
  useReplica: (_replica: unknown, args: unknown) => args ? { state: 'value', value: topic } : { state: 'unknown' },
  valueOf: (reading: { state: string; value?: unknown }) => reading.state === 'value' ? reading.value : undefined,
}))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))

const { useChatLine } = await import('../../../../apps/desktop/src/store/useChatConversation')
const { announceTopicLineChange } = await import('../../../../apps/desktop/src/lib/topicLineChanges')

const snapshot = { messageWindow: { messages: [], hasOlder: false, loading: null }, openSettled: true, loading: false, memberReadSeqs: {},
  activeThreadRootId: null, threadMessages: [], loadingThread: false }
const noActions = {}
const access = {
  read: () => snapshot, subscribe: () => () => undefined, setFollowingTail: () => undefined, actions: () => noActions, errorOf: () => null,
} as never
const group = { id: 'g-1', kind: 'group' } as ChatItem
const mounted: Array<() => void> = []
afterEach(() => { for (const unmount of [...mounted]) unmount(); refresh.mockClear() })

/** The hook in a component; `render` with new chats re-renders it. */
function mount(chats: readonly ChatItem[]) {
  const root = createRoot(document.createElement('div'))
  const current: { activeChat?: unknown } = {}
  function Line({ chats }: { chats: readonly ChatItem[] }) { current.activeChat = useChatLine('t-1', access, chats).activeChat; return null }
  const render = (next: readonly ChatItem[]) => act(() => root.render(<Line chats={next} />))
  render(chats)
  const unmount = () => { if (mounted.includes(unmount)) { mounted.splice(mounted.indexOf(unmount), 1); act(() => root.unmount()) } }
  mounted.push(unmount)
  return { current, render, unmount }
}

describe('a topic I read without a seat', () => {
  it('is read again by its row or a gap on its group\'s head channel, and by its group leaving or coming back to my list', () => {
    const { current, render, unmount } = mount([group])
    expect(current.activeChat).toBe(topic)
    expect(refresh).not.toHaveBeenCalled()
    act(() => {
      announceTopicLineChange('me', 'g-1', { kind: 'row', topicId: 't-2' }) // another topic
      announceTopicLineChange('me', 'g-2', { kind: 'all' }) // another group
      announceTopicLineChange('other', 'g-1', { kind: 'row', topicId: 't-1' }) // another account
      announceTopicLineChange('me', 'g-1', { kind: 'message', topicId: 't-1', messageId: 'm', createdAt: 'x' }) // a message
    })
    expect(refresh).not.toHaveBeenCalled()
    act(() => announceTopicLineChange('me', 'g-1', { kind: 'row', topicId: 't-1' }))
    act(() => announceTopicLineChange('me', 'g-1', { kind: 'all' }))
    expect(refresh).toHaveBeenCalledTimes(2)
    render([])
    expect(refresh).toHaveBeenCalledTimes(3)
    render([group])
    expect(refresh).toHaveBeenCalledTimes(4)
    unmount()
  })

  it('a topic in my list is the list\'s: no head channel watch', () => {
    const { unmount } = mount([group, topic])
    act(() => announceTopicLineChange('me', 'g-1', { kind: 'row', topicId: 't-1' }))
    expect(refresh).not.toHaveBeenCalled()
    unmount()
  })
})
