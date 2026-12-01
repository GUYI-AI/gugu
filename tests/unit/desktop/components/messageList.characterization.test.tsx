// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { MessageList, type ChatListRowItem, type MessageListRowProps } from '@/components/chat/MessageList'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('@/components/chat/MessageBubble', () => ({
  MessageBubble: ({ msg }: { msg: MessageItem }) => <span>{msg.content}</span>,
}))

type ListProps = ComponentProps<typeof MessageList>
let harness: ReturnType<typeof createReactHarness>
const noop = () => {}

function row(id: string, seq: number, extra: Partial<MessageItem> = {}): ChatListRowItem {
  return { type: 'message', message: message({ id, seq, content: id, ...extra }) }
}

function rowPropsFor(rows: ChatListRowItem[]): MessageListRowProps {
  return {
    rows, messages: rows.map(({ message }) => message), mobile: false, memberReadSeqs: {},
    deliveryWaits: new Map(), recipientFacts: { agentIds: new Set(), wakes: new Map() }, memberProfiles: {},
    isGroupChat: false, onReaction: noop, onQuote: noop, onForward: noop, onDelete: noop, onVisible: noop,
    selectMode: false, selectedIds: new Set(), onToggleSelect: noop, onEnterSelectMode: undefined,
    flashMessageId: null, readReceiptHandle: undefined, memberProfileOpener: undefined,
    onOpenTopic: undefined, topicAnchors: undefined, onOpenTopicAnchor: undefined, agentFloodNoticeMessageId: undefined,
    onAgentFloodUndone: undefined, onOpenFile: undefined, onMentionMember: undefined,
  }
}

async function renderList(rows: ChatListRowItem[], props: Partial<ListProps>) {
  await renderWithAppProviders(harness, <MessageList rows={rows} rowProps={rowPropsFor(rows)} readOnly {...props} />)
}

const scroller = () => harness.container.querySelector<HTMLElement>('[data-testid="chat-message-list"]')!
const unreadButton = () => harness.container.querySelector<HTMLButtonElement>('[data-unread-above]')

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  harness = createReactHarness()
})

afterEach(() => {
  harness.cleanup()
  vi.unstubAllGlobals()
})

describe('MessageList first unread', () => {
  it('waits for the list to land before offering a jump to an older missing message', async () => {
    const rows = [row('first', 10), row('latest', 11)]
    const unreadAbove = { messageId: 'earlier', messageSeq: 9, label: 'Unread messages', onJump: vi.fn() }
    await renderList(rows, { initialTopMostItemIndex: null, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('hidden')
    expect(unreadButton()).toBeNull()

    await renderList(rows, { initialTopMostItemIndex: { index: 'LAST', align: 'end' }, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('')
    expect(unreadButton()?.textContent).toBe('Unread messages')
    await act(async () => unreadButton()?.click())
    expect(unreadAbove.onJump).toHaveBeenCalledTimes(1)
  })

  it('does not show a jump for a missing unread message newer than the loaded window', async () => {
    await renderList([row('first', 10), row('latest', 11)], {
      unreadAbove: { messageId: 'later', messageSeq: 12, label: 'Unread messages', onJump: vi.fn() },
    })
    expect(unreadButton()).toBeNull()
  })

  it('tracks the visible album row for an unread file inside that album', async () => {
    const group = { content_type: 'attachment', send_group_id: 'one-send', send_group_size: 2 } satisfies Partial<MessageItem>
    const rows = [row('first-file', 10, group), row('unread-file', 11, group), row('latest', 12)]
    let above = true
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.msgId === 'first-file') return new DOMRect(0, above ? -40 : 40, 400, 20)
      return new DOMRect(0, 0, 400, 300)
    })
    const onSeen = vi.fn()
    await renderList(rows, {
      unreadAbove: { messageId: 'unread-file', messageSeq: 11, label: 'Unread messages', onJump: vi.fn(), onSeen },
    })
    const drawn = [...scroller().querySelectorAll<HTMLElement>('[role="listitem"]')]
    expect(drawn.map((element) => [element.dataset.msgId, element.getAttribute('aria-posinset'), element.getAttribute('aria-setsize')]))
      .toEqual([['first-file', '1', '2'], ['latest', '2', '2']])
    expect(unreadButton()).not.toBeNull()
    expect(onSeen).not.toHaveBeenCalled()

    above = false
    await act(async () => scroller().dispatchEvent(new Event('scroll')))
    expect(onSeen).toHaveBeenCalledTimes(1)
    expect(unreadButton()).toBeNull()
  })
})
