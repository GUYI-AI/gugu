// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { MessageList, type ChatListRowItem, type MessageListRowProps } from '@/components/chat/MessageList'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'
import { i18n } from '@/i18n/runtime'
import '@/i18n/registerMessagingCatalog'

vi.mock('@/components/chat/MessageBubble', () => ({
  MessageBubble: ({ msg }: { msg: MessageItem }) => <span data-message-sender-id={msg.sender_user_id ?? undefined}>{msg.content}</span>,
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

beforeEach(async () => {
  await i18n.changeLanguage('en-US')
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
    const unreadAbove = { messageId: 'earlier', messageSeq: 9, count: 18, onJump: vi.fn() }
    await renderList(rows, { initialTopMostItemIndex: null, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('hidden')
    expect(unreadButton()).toBeNull()

    await renderList(rows, { initialTopMostItemIndex: { index: 'LAST', align: 'end' }, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('')
    expect(unreadButton()?.textContent).toBe('18 new messages')
    expect(unreadButton()?.querySelector('svg')).not.toBeNull()
    await act(async () => unreadButton()?.click())
    expect(unreadAbove.onJump).toHaveBeenCalledTimes(1)
  })

  it('does not guess a count before the opening snapshot is ready', async () => {
    const rows = [row('first', 10), row('latest', 11)]
    const onJump = vi.fn()
    await renderList(rows, { unreadAbove: { messageId: 'earlier', messageSeq: 9, count: null, onJump } })
    expect(unreadButton()).toBeNull()
    await renderList(rows, { unreadAbove: { messageId: 'earlier', messageSeq: 9, count: 100, onJump } })
    expect(unreadButton()?.textContent).toBe('99+ new messages')
  })

  it('does not show a jump for a missing unread message newer than the loaded window', async () => {
    await renderList([row('first', 10), row('latest', 11)], {
      unreadAbove: { messageId: 'later', messageSeq: 12, count: 1, onJump: vi.fn() },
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
      unreadAbove: { messageId: 'unread-file', messageSeq: 11, count: 1, onJump: vi.fn(), onSeen },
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

describe('MessageList sender avatar mention', () => {
  const sender: MemberProfileCardModel = { id: 'peer', displayName: 'Peer', avatar: null, email: null, type: 'human', role: 'member' }
  const avatar = () => harness.container.querySelector<HTMLElement>('[data-message-sender-id="peer"]')!
  const press = (type: string, pointerType?: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    if (pointerType) Object.defineProperty(event, 'pointerType', { value: pointerType })
    avatar().dispatchEvent(event)
    return event
  }
  async function renderGroup(onMentionMember: (target: { id: string; name: string }) => void) {
    const rows = [row('hello', 10, { sender_user_id: 'peer', is_mine: false })]
    await renderList(rows, { rowProps: { ...rowPropsFor(rows), isGroupChat: true, memberProfiles: { peer: sender }, onMentionMember } })
  }

  it('mentions the sender on a touch long-press, where iOS sends no contextmenu', async () => {
    vi.useFakeTimers()
    try {
      const onMention = vi.fn()
      await renderGroup(onMention)
      await act(async () => { press('pointerdown', 'touch') })
      await act(async () => { vi.advanceTimersByTime(500) })
      expect(onMention).toHaveBeenCalledWith({ id: 'peer', name: 'Peer' })
      // Android also sends contextmenu for the same press: still one mention.
      await act(async () => { press('contextmenu') })
      expect(onMention).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('mentions the sender on a right-click, once per press', async () => {
    const onMention = vi.fn()
    await renderGroup(onMention)
    for (const _ of [1, 2]) {
      await act(async () => { press('pointerdown', 'mouse') })
      let event!: MouseEvent
      await act(async () => { event = press('contextmenu') })
      expect(event.defaultPrevented).toBe(true)
    }
    expect(onMention).toHaveBeenCalledTimes(2)
  })
})
