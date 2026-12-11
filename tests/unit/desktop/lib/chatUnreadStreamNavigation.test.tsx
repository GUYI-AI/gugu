// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestUnreadMessageReveal, type UnreadLocator } from '@/lib/chatUnreadLocator'
import { getUnreadLocatorWindow } from '@/lib/chatUnreadLocatorMessages'
import { useChatUnreadStreamNavigation } from '@/lib/chatUnreadStreamNavigation'
import { writeRead } from '@/lib/readWriter'
import { chat, createReactHarness, message } from '../../../support/testHarness'

vi.mock('@/lib/chatUnreadLocator', async (original) => ({
  ...await original<typeof import('@/lib/chatUnreadLocator')>(),
  requestUnreadMessageReveal: vi.fn(),
}))
vi.mock('@/lib/chatUnreadLocatorMessages', () => ({ getUnreadLocatorWindow: vi.fn(), countUnreadAtOpening: async () => 1 }))
vi.mock('@/lib/readWriter', async (original) => ({
  ...await original<typeof import('@/lib/readWriter')>(),
  writeRead: vi.fn(async () => {}),
}))

const loadWindow = vi.mocked(getUnreadLocatorWindow)
const reveal = vi.mocked(requestUnreadMessageReveal)
const commitRead = vi.mocked(writeRead)
const main = { message_id: 'unread', message_seq: 20, first_call: null } satisfies UnreadLocator
type Navigation = ReturnType<typeof useChatUnreadStreamNavigation>
type Dependencies = Parameters<typeof useChatUnreadStreamNavigation>[0]

let harness: ReturnType<typeof createReactHarness> | undefined

async function mount(locator: UnreadLocator = main) {
  let navigation: Navigation | undefined
  let epoch = 0
  const activeChatIdRef: Dependencies['activeChatIdRef'] = { current: null }
  const deps: Dependencies = {
    user: { id: 'reader' },
    chatsRef: { current: [chat({ first_unread: { message_id: locator.message_id, seq: locator.message_seq },
      first_call: locator.first_call, calls: locator.first_call ? 1 : 0 })] },
    activeChatIdRef,
    cancelChatOpenRef: { current: vi.fn() },
    isChatOpen: () => true,
    getMessageSnapshotEpoch: () => epoch,
    setActiveChatId: vi.fn((id: string) => { activeChatIdRef.current = id }),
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

  it('reveals the main-line window before advancing its read cursor', async () => {
    const loaded = message({ id: 'unread', seq: 20 })
    const { getNavigation, deps } = await mount()
    loadWindow.mockResolvedValue({ anchorRows: [loaded], forwardRows: [], reachedTail: true, tailSeq: 42 })
    const viewport = document.createElement('div')

    reveal.mockImplementation(async (target, isCurrent, surface, commit) => {
      expect(target.locator).toEqual(main)
      expect(surface).toBe(viewport)
      expect(isCurrent?.()).toBe(true)
      expect(commit).toEqual({ rows: [loaded], readSeq: 42, reachedTail: true })
      expect(commitRead).not.toHaveBeenCalled()
    })
    await act(() => getNavigation().openStreamAtLocator('chat-1', undefined, viewport))

    expect(deps.setActiveChatId).not.toHaveBeenCalled()
    expect(commitRead).toHaveBeenCalledExactlyOnceWith({ kind: 'main', chatId: 'chat-1', seq: 42 })
    expect(deps.loadChats).toHaveBeenCalledExactlyOnceWith({ acceptEmpty: true })
  })

  it('opens the next visible row when this device has hidden the server anchor', async () => {
    const next = message({ id: 'next', seq: 21 })
    const { getNavigation } = await mount()
    loadWindow.mockResolvedValue({ anchorHidden: true, anchorRows: [], forwardRows: [next], reachedTail: true, tailSeq: 42 })
    await act(() => getNavigation().openStreamAtLocator('chat-1'))

    expect(reveal.mock.calls[0]?.[0].locator).toMatchObject({ message_id: next.id, message_seq: next.seq })
    expect(commitRead).toHaveBeenCalledExactlyOnceWith({ kind: 'main', chatId: 'chat-1', seq: 42 })
  })

  it('keeps ordinary read behavior when the entire locator window is hidden', async () => {
    const { getNavigation } = await mount()
    loadWindow.mockResolvedValue({ anchorHidden: true, anchorRows: [], forwardRows: [], reachedTail: true, tailSeq: 42 })
    await act(() => getNavigation().openStreamAtLocator('chat-1'))

    expect(reveal).not.toHaveBeenCalled()
    expect(commitRead).toHaveBeenCalledExactlyOnceWith({ kind: 'main', chatId: 'chat-1', seq: 42 })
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

  it('lands on the first unread, not on the first call, and consumes the entry', async () => {
    const addressed = { ...main, first_call: { message_id: 'called', seq: 25 } }
    const { getNavigation } = await mount(addressed)
    await act(async () => { getNavigation().beginChatOpen('chat-1'); getNavigation().finishChatOpen('chat-1') })
    expect(getNavigation().entryFor('chat-1')?.locator).toEqual({ ...addressed, first_call: null })

    await act(() => getNavigation().jumpToUnreadEntry('chat-1'))

    expect(reveal).toHaveBeenCalledOnce()
    expect(reveal.mock.calls[0]![0].locator.message_id).toBe('unread')
    expect(getNavigation().entryFor('chat-1')).toBeNull()
    expect(commitRead).toHaveBeenCalledExactlyOnceWith({ kind: 'main', chatId: 'chat-1', seq: 42 })
  })
})
