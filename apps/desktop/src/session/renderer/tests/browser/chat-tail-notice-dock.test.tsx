import { act, useRef, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatTailNotice } from '@/components/chat/ChatTailNotice'
import { useFollowingTail, useTailPinning } from '@/components/chat/useFollowingTail'
import { useFlowList, type FlowListHandle } from '@/lib/flowList'
import { ChatHistoryWindow, type HistoryWindow } from '@/store/chatHistoryWindow'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => harness?.cleanup())

const newer = { hasNewer: true, newMessageCount: 3 } as HistoryWindow

it.each([60, 320])('keeps the new-messages pill above the running agents row and a %ipx composer', async (composerHeight) => {
  await page.viewport(1000, 800)
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  await renderWithAppProviders(harness, <>
    <div style={{ flex: '1', minHeight: 0 }} />
    <ChatTailNotice window={newer} onClick={() => {}} />
    <ChatBottomDock reserve={false} above={<div data-testid="running-row" style={{ height: 36 }} />}>
      <div style={{ height: composerHeight }} />
    </ChatBottomDock>
  </>)
  const notice = harness.container.querySelector<HTMLElement>('[data-testid="chat-tail-notice"]')!
  const running = harness.container.querySelector<HTMLElement>('[data-testid="running-row"]')!
  // The dock measures itself after layout; the pill reads that height.
  await until('the pill reads the dock height', () => notice.getBoundingClientRect().bottom <= running.getBoundingClientRect().top)
  expect(notice.getBoundingClientRect().bottom, 'the pill clears the running agents row').toBeLessThanOrEqual(running.getBoundingClientRect().top)
  expect(running.getBoundingClientRect().top - notice.getBoundingClientRect().bottom, 'and stays next to it').toBeLessThanOrEqual(16)
})

const no = () => false
const ignore = () => {}
const row = (seq: number) => message({ id: 'm' + seq, chat_id: 'room', seq, is_mine: false, content: 'Reply ' + seq })

it.each([false, true])('acknowledges an already visible reply without scrolling, running row %s', async running => {
  await page.viewport(1100, 840)
  const history = new ChatHistoryWindow()
  history.reset('room', [row(1)])
  const scrolled = vi.fn(), fetchLatest = vi.fn(async () => {})
  const follow = (value: boolean | undefined) => { if (value !== undefined) history.setFollowingTail(value) }
  const bottom = { current: true }
  function Scene() {
    const state = useSyncExternalStore(history.subscribe, history.getSnapshot)
    const scrollerRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null), listRef = useRef<FlowListHandle>(null)
    const { onAtBottomChange } = useFollowingTail({ resetKey: 'room', hasNewer: state.hasNewer, loading: !!state.loading,
      unreadNavigationPending: false, isPreservingPosition: no, isAtBottomRef: bottom, setFollowingTail: follow })
    const { pinToBottom } = useTailPinning({ resetKey: 'room', messages: state.messages, enabled: true, messageWindow: state,
      listRef, scrollerRef, isAtBottomRef: bottom, isPreservingPosition: no, prepareForSavedPosition: no,
      forgetSavedPosition: ignore, returnToLatest: fetchLatest, onError: ignore })
    const { start, end } = useFlowList({ scrollerRef, contentRef, resetKey: 'room', handleRef: listRef, landing: { index: 'LAST', align: 'end' },
      rowIds: state.messages.map(item => item.id), followTail: true, onAtBottomChange, atBottomThreshold: 80 })
    return <>
      <div ref={scrollerRef} onScroll={scrolled} style={{ height: 500, overflow: 'auto' }}>
        <div ref={contentRef}>{state.messages.slice(start, end).map(item => <div key={item.id}>{item.content}</div>)}</div>
      </div>
      <ChatTailNotice window={state} onClick={pinToBottom} />
      <ChatBottomDock reserve={false} running={running} above={running && <div data-running-bar-content="" style={{ height: 36 }} />}>
        <div style={{ height: 108 }} />
      </ChatBottomDock>
    </>
  }
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  await renderWithAppProviders(harness, <Scene />)
  // A position restore withdraws following without moving the viewport. The new reply fits without a scroll.
  await act(async () => {
    bottom.current = false
    history.setFollowingTail(false)
    history.update([row(1), row(2)])
  })
  const notice = page.getByTestId('chat-tail-notice')
  await expect.element(page.getByText('Reply 2')).toBeVisible()
  expect(history.getSnapshot().newMessageCount).toBe(1)
  await notice.click()
  await expect.element(notice).not.toBeInTheDocument()
  expect(history.isFollowingTail()).toBe(true)
  expect(history.getSnapshot().newMessageCount).toBe(0)
  expect(scrolled).not.toHaveBeenCalled()
  expect(fetchLatest).not.toHaveBeenCalled()
  await act(async () => history.update([row(1), row(2), row(3)]))
  expect(history.getSnapshot().newMessageCount).toBe(0)
})
