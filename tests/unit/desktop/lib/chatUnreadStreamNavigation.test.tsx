// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatUnreadLocator, MessageItem } from '@gugu/core/shared/types/chat'
import { requestUnreadMessageReveal } from '@/lib/chatUnreadLocator'
import { getUnreadLocatorWindow } from '@/lib/chatUnreadLocatorMessages'
import { useChatUnreadStreamNavigation } from '@/lib/chatUnreadStreamNavigation'
import { writeRead } from '@/lib/readWriter'
import { chat, createReactHarness, message } from '../../../support/testHarness'

vi.mock('@/lib/chatUnreadLocator', async (original) => ({
  ...await original<typeof import('@/lib/chatUnreadLocator')>(),
  requestUnreadMessageReveal: vi.fn(),
}))
vi.mock('@/lib/chatUnreadLocatorMessages', () => ({ getUnreadLocatorWindow: vi.fn() }))
vi.mock('@/lib/readWriter', async (original) => ({
  ...await original<typeof import('@/lib/readWriter')>(),
  writeRead: vi.fn(async () => {}),
}))

const loadWindow = vi.mocked(getUnreadLocatorWindow)
const reveal = vi.mocked(requestUnreadMessageReveal)
const commitRead = vi.mocked(writeRead)
const main = {
  stream_id: 'main:chat-1', stream_kind: 'main', thread_root_id: null,
  message_id: 'unread', message_seq: 20, unread_count: 4, addressed_count: 0,
  cursor_seq: 19, version: 1, is_marked_unread: false,
} satisfies ChatUnreadLocator
type Navigation = ReturnType<typeof useChatUnreadStreamNavigation>
type Dependencies = Parameters<typeof useChatUnreadStreamNavigation>[0]

let harness: ReturnType<typeof createReactHarness> | undefined

async function mount(locator: ChatUnreadLocator = main, initialRows: MessageItem[] = []) {
  let navigation: Navigation | undefined
  let epoch = 0
  let rootId: string | null = null
  let rows = initialRows
  const activeChatIdRef: Dependencies['activeChatIdRef'] = { current: null }
  const deps: Dependencies = {
    user: { id: 'reader' },
    chatsRef: { current: [chat({ unread_locator: locator })] },
    activeChatIdRef,
    cancelChatOpenRef: { current: vi.fn() },
    isChatOpen: () => true,
    threadRootOf: () => rootId,
    getMessageSnapshotEpoch: () => epoch,
    setActiveChatId: vi.fn((id: string) => { activeChatIdRef.current = id }),
    setActiveThreadRootId: vi.fn((id: string | null) => { rootId = id }),
    setLoadingThread: vi.fn(),
    setThreadMessages: (update) => { rows = typeof update === 'function' ? update(rows) : update },
    loadChats: vi.fn(async () => {}),
  }

  function Host() {
    navigation = useChatUnreadStreamNavigation(deps)
    return null
  }

  harness = createReactHarness()
  await harness.render(<Host />)
  return {
    deps,
    getNavigation() {
      if (!navigation) throw new Error('navigation hook did not mount')
      return navigation
    },
    getRows: () => rows,
    bumpEpoch: () => { epoch += 1 },
  }
}

describe('unread stream navigation', () => {
  beforeEach(() => {
    loadWindow.mockReset().mockResolvedValue({ anchorRows: [], forwardRows: [], reachedTail: true, tailSeq: 42 })
    reveal.mockReset().mockResolvedValue(undefined)
    commitRead.mockClear()
  })
  afterEach(() => {
    harness?.cleanup()
    harness = undefined
  })

  it('waits for a thread reveal, keeps only that thread’s rows, then commits the tail cursor', async () => {
    const thread = { ...main, stream_kind: 'thread', stream_id: 'thread:topic-new', thread_root_id: 'topic-new' } satisfies ChatUnreadLocator
    const old = message({ id: 'old-reply', thread_root_id: 'topic-old', seq: 19 })
    const retained = message({ id: 'pending', thread_root_id: 'topic-new', seq: -1 })
    const loaded = message({ id: 'unread', thread_root_id: 'topic-new', seq: 20 })
    const { getNavigation, deps, getRows } = await mount(thread, [old, retained])
    loadWindow.mockResolvedValue({ anchorRows: [loaded], forwardRows: [], reachedTail: true, tailSeq: 42 })
    const viewport = document.createElement('div')

    reveal.mockImplementation(async (target, isCurrent, surface, commit) => {
      expect(target.locator).toEqual(thread)
      expect(surface).toBe(viewport)
      expect(isCurrent?.()).toBe(true)
      expect(commit).toEqual({ rows: [loaded], readSeq: 42, reachedTail: true })
      expect(commitRead).not.toHaveBeenCalled()
      expect(getRows().map(row => row.id).sort()).toEqual(['pending', 'unread'])
    })
    await act(() => getNavigation().openStreamAtLocator('chat-1', undefined, viewport))

    expect(deps.setActiveChatId).not.toHaveBeenCalled()
    expect(deps.setLoadingThread).toHaveBeenNthCalledWith(1, true, 'chat-1')
    expect(deps.setLoadingThread).toHaveBeenNthCalledWith(2, false, 'chat-1')
    expect(commitRead).toHaveBeenCalledExactlyOnceWith({ kind: 'thread', chatId: 'chat-1', rootId: 'topic-new', seq: 42 })
    expect(deps.loadChats).toHaveBeenCalledExactlyOnceWith({ acceptEmpty: true })
  })

  it('finishes a superseded reveal without advancing the cursor or refreshing chats', async () => {
    const { getNavigation, deps, bumpEpoch } = await mount()
    reveal.mockImplementation(async (_target, isCurrent) => {
      expect(isCurrent?.()).toBe(true)
      bumpEpoch()
      expect(isCurrent?.()).toBe(false)
    })

    await act(() => getNavigation().openStreamAtLocator('chat-1'))

    expect(deps.setActiveChatId).toHaveBeenCalledWith('chat-1')
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(commitRead).not.toHaveBeenCalled()
    expect(deps.loadChats).not.toHaveBeenCalled()
    expect(getNavigation().ownsChat('chat-1')).toBe(false)
  })

  it('consumes a saved addressed entry after reveal without reading past it', async () => {
    const addressed = { ...main, addressed_count: 1, first_addressed_message_id: 'unread', first_addressed_seq: 20 }
    const { getNavigation, deps } = await mount(addressed)
    await act(async () => { getNavigation().beginChatOpen('chat-1'); getNavigation().finishChatOpen('chat-1') })
    expect(getNavigation().entryFor('chat-1')?.locator).toEqual(addressed)

    await act(() => getNavigation().jumpToUnreadEntry('chat-1'))

    expect(reveal).toHaveBeenCalledTimes(1)
    expect(getNavigation().entryFor('chat-1')).toBeNull()
    expect(commitRead).not.toHaveBeenCalled()
    expect(deps.loadChats).toHaveBeenCalledExactlyOnceWith({ acceptEmpty: true })
  })
})
