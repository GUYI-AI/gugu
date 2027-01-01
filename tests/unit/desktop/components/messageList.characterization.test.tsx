// @vitest-environment jsdom
import { act, useLayoutEffect, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { HTML_RENDER_RETAIN_ROW } from '@gugu/session-chat-ui/markdown-figures'
import { MessageList, type ChatListRowItem, type MessageListRowProps } from '@/components/chat/MessageList'
import { createReactHarness, message, renderWithAppProviders } from '../../../support/testHarness'

vi.mock('@/components/chat/MessageBubble', () => ({
  MessageBubble: ({ msg, groupedWithNext }: { msg: MessageItem; groupedWithNext: boolean }) => <span data-grouped-next={groupedWithNext} data-message-sender-id={msg.sender_user_id ?? undefined}>{msg.content}</span>,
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
    recipientFacts: { agentIds: new Set(), wakes: new Map() }, memberProfiles: {},
    isRoomChat: false, onReaction: noop, onQuote: noop, onForward: noop, onDelete: noop, onVisible: noop,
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

// jsdom lays nothing out: rows are placed by hand, as the browser's intersection geometry would report them (@@@row-placement).
const VIEW = new DOMRect(0, 0, 400, 300)
let observers: { callback: IntersectionObserverCallback; targets: Set<Element> }[] = []
async function place(id: string, top: number, height = 20) {
  const bounds = new DOMRect(0, top, 400, height)
  const shown = Math.max(0, Math.min(top + height, VIEW.bottom) - Math.max(top, VIEW.top))
  await act(async () => {
    for (const observer of observers) for (const target of observer.targets) {
      if ((target as HTMLElement).dataset.msgId !== id) continue
      observer.callback([{ target, time: 0, isIntersecting: shown > 0, intersectionRatio: shown / height, boundingClientRect: bounds, rootBounds: VIEW,
        intersectionRect: new DOMRect(0, Math.max(top, 0), 400, shown) }], observer as never)
    }
  })
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  observers = []
  vi.stubGlobal('IntersectionObserver', class {
    private readonly observed: { callback: IntersectionObserverCallback; targets: Set<Element> }
    constructor(callback: IntersectionObserverCallback) { this.observed = { callback, targets: new Set() }; observers.push(this.observed) }
    observe(target: Element) { this.observed.targets.add(target) }
    unobserve(target: Element) { this.observed.targets.delete(target) }
    disconnect() { this.observed.targets.clear() }
  })
  harness = createReactHarness()
})

afterEach(() => {
  harness.cleanup()
  vi.unstubAllGlobals()
})

it('groups the previous tail with an arriving message in the first layout that includes both', async () => {
  const first = row('one', 1)
  const layouts: (string | null)[] = []
  function Witness({ rows }: { rows: ChatListRowItem[] }) {
    useLayoutEffect(() => {
      if (scroller().querySelector('[data-msg-id="two"]')) {
        layouts.push(scroller().querySelector('[data-msg-id="one"] [data-grouped-next]')!.getAttribute('data-grouped-next'))
      }
    }, [rows])
    return <MessageList rows={rows} rowProps={rowPropsFor(rows)} readOnly />
  }
  await renderWithAppProviders(harness, <Witness rows={[first]} />)
  expect(scroller().querySelector('[data-grouped-next="true"]')).toBeNull()
  await renderWithAppProviders(harness, <Witness rows={[first, row('two', 2)]} />)
  expect(layouts[0]).toBe('true')
})

it('keeps a retained row mounted across a window slide and drops it on authoritative removal', async () => {
  const rows = [row('one', 1), row('two', 2), row('three', 3)]
  await renderList(rows, {})
  const retained = scroller().querySelector('[data-msg-id="two"]')!
  await act(async () => { retained.dispatchEvent(new Event(HTML_RENDER_RETAIN_ROW, { bubbles: true })) })
  await renderList([rows[2]], {})
  expect(scroller().querySelector('[data-parked-message]')).toBe(retained)
  await renderList(rows, {})
  expect(scroller().querySelector('[data-msg-id="two"]')).toBe(retained)
  await renderList([rows[0], rows[2]], {})
  expect(retained.isConnected).toBe(false)
})

describe('MessageList first unread', () => {
  it('waits for the list to land before offering a jump to an older missing message', async () => {
    const rows = [row('first', 10), row('latest', 11)]
    const unreadAbove = { messageId: 'earlier', messageSeq: 9, calls: 0, onJump: vi.fn() }
    await renderList(rows, { initialTopMostItemIndex: null, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('hidden')
    expect(unreadButton()).toBeNull()

    await renderList(rows, { initialTopMostItemIndex: { index: 'LAST', align: 'end' }, unreadAbove })
    expect(scroller().parentElement?.style.visibility).toBe('')
    expect(unreadButton()?.textContent).toMatch(/↑/)
    await act(async () => unreadButton()?.click())
    expect(unreadAbove.onJump).toHaveBeenCalledTimes(1)
  })

  it('does not show a jump for a missing unread message newer than the loaded window', async () => {
    await renderList([row('first', 10), row('latest', 11)], {
      unreadAbove: { messageId: 'later', messageSeq: 12, calls: 0, onJump: vi.fn() },
    })
    expect(unreadButton()).toBeNull()
  })

  it('tracks the visible album row for an unread file inside that album', async () => {
    const group = { content_type: 'attachment', send_group_id: 'one-send', send_group_size: 2 } satisfies Partial<MessageItem>
    const rows = [row('first-file', 10, group), row('unread-file', 11, group), row('latest', 12)]
    const onSeen = vi.fn()
    await renderList(rows, {
      unreadAbove: { messageId: 'unread-file', messageSeq: 11, calls: 0, onJump: vi.fn(), onSeen },
    })
    const drawn = [...scroller().querySelectorAll<HTMLElement>('[role="listitem"]')]
    expect(drawn.map((element) => [element.dataset.msgId, element.getAttribute('aria-posinset'), element.getAttribute('aria-setsize')]))
      .toEqual([['first-file', '1', '2'], ['latest', '2', '2']])
    await place('first-file', -40)
    expect(unreadButton()).not.toBeNull()
    expect(onSeen).not.toHaveBeenCalled()

    // Shown with no scroll: the row moving into the view is what counts.
    await place('first-file', 40)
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
    await renderList(rows, { rowProps: { ...rowPropsFor(rows), isRoomChat: true, memberProfiles: { peer: sender }, onMentionMember } })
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

describe('MessageList multi-select', () => {
  it('draws a system notice as ever: no tick, nothing to press', async () => {
    const onToggleSelect = vi.fn()
    const rows = [
      row('joined', 1, { content_type: 'system', sender_user_id: null, client_message_id: 'member-joined:joined:user-2' }),
      row('words', 2),
    ]
    await renderList(rows, { rowProps: { ...rowPropsFor(rows), selectMode: true, onToggleSelect } })
    expect(harness.container.querySelectorAll('[role="checkbox"]')).toHaveLength(1)
    const notice = harness.container.querySelector<HTMLElement>('[data-testid="member-join-notice"]')!
    expect(notice.closest('[inert]')).not.toBeNull()
    await act(async () => { notice.click() })
    expect(onToggleSelect).not.toHaveBeenCalled()
  })
})
