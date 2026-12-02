// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTailPinning } from '@/components/chat/useFollowingTail'
import { createReactHarness } from '../../../support/testHarness'

type PinningInputs = Parameters<typeof useTailPinning>[0]
type HistoryWindow = NonNullable<PinningInputs['messageWindow']>

function history(navigation: HistoryWindow['navigation'] = 'reset', navigationVersion = 0): HistoryWindow {
  return { hasNewer: false, loading: null, navigation, navigationVersion }
}

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness.cleanup() })

function fixture(overrides: Partial<PinningInputs> = {}) {
  harness = createReactHarness()
  const list = { scrollToIndex: vi.fn(), autoscrollToBottom: vi.fn() }
  const isAtBottomRef = { current: true }
  const prepareForSavedPosition = vi.fn(() => false)
  const forgetSavedPosition = vi.fn()
  const returnToLatest = vi.fn(async () => {})
  const onError = vi.fn()
  let result: ReturnType<typeof useTailPinning>
  let input: PinningInputs = {
    resetKey: 'room', messages: [{ id: 'tail' }], enabled: true, messageWindow: history(),
    scrollerRef: { current: null }, listRef: { current: list },
    isAtBottomRef, isPreservingPosition: () => false, prepareForSavedPosition, forgetSavedPosition,
    returnToLatest, onError, ...overrides,
  }
  function Reader({ options }: { options: PinningInputs }) {
    result = useTailPinning(options)
    return null
  }
  return {
    render: (patch: Partial<PinningInputs> = {}) => {
      input = { ...input, ...patch }
      return harness.render(<Reader options={input} />)
    },
    pin: async () => { await act(async () => { result.pinToBottom() }) },
    list, isAtBottomRef, prepareForSavedPosition, forgetSavedPosition, returnToLatest, onError,
  }
}

it('leaves anchor and older navigation alone until the reader explicitly returns to latest', async () => {
  const pane = fixture()
  await pane.render({ messages: [], messageWindow: history('anchor', 1) })
  await pane.render({ messages: [{ id: 'anchor' }] })
  expect(pane.prepareForSavedPosition).not.toHaveBeenCalled()
  expect(pane.list.autoscrollToBottom).not.toHaveBeenCalled()
  await pane.render({ messages: [{ id: 'older' }], messageWindow: history('older', 2) })
  expect(pane.list.autoscrollToBottom).not.toHaveBeenCalled()
  pane.isAtBottomRef.current = false
  await pane.render({ messages: [{ id: 'latest' }], messageWindow: history('latest', 3) })
  expect(pane.forgetSavedPosition).toHaveBeenCalledOnce()
  expect(pane.list.autoscrollToBottom).toHaveBeenCalledOnce()
  expect(pane.isAtBottomRef.current).toBe(true)
})

it('preserves a saved position on the first populated feed and pins a later append at the bottom', async () => {
  const pane = fixture()
  pane.prepareForSavedPosition.mockReturnValue(true)
  await pane.render({ messages: [] })
  expect(pane.prepareForSavedPosition).not.toHaveBeenCalled()
  await pane.render({ messages: [{ id: 'a' }] })
  expect(pane.prepareForSavedPosition).toHaveBeenCalledOnce()
  expect(pane.list.autoscrollToBottom).not.toHaveBeenCalled()
  pane.isAtBottomRef.current = false
  await pane.render({ messages: [{ id: 'a' }, { id: 'b' }] })
  expect(pane.list.autoscrollToBottom).not.toHaveBeenCalled()
  pane.isAtBottomRef.current = true
  await pane.render({ messages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] })
  expect(pane.list.autoscrollToBottom).toHaveBeenCalledOnce()
})

it('asks for the newer window once and reports a failed return to latest', async () => {
  const pane = fixture({ messageWindow: { ...history(), hasNewer: true } })
  const error = new Error('Latest messages could not be read')
  pane.prepareForSavedPosition.mockReturnValue(true)
  pane.returnToLatest.mockRejectedValueOnce(error)
  await pane.render()
  await pane.pin()
  expect(pane.returnToLatest).toHaveBeenCalledOnce()
  expect(pane.onError).toHaveBeenCalledExactlyOnceWith(error)
  expect(pane.list.autoscrollToBottom).not.toHaveBeenCalled()
  await pane.render({ messageWindow: { ...history(), hasNewer: true, loading: 'latest' } })
  await pane.pin()
  expect(pane.returnToLatest).toHaveBeenCalledOnce()
  expect(pane.forgetSavedPosition).toHaveBeenCalledTimes(2)
})

it('pins the scroller before a list handle mounts and leaves a restoring viewport alone', async () => {
  const scroller = document.createElement('div')
  Object.defineProperty(scroller, 'scrollHeight', { value: 520 })
  let restoring = false
  const pane = fixture({
    scrollerRef: { current: scroller }, listRef: { current: null }, isPreservingPosition: () => restoring,
  })
  await pane.render()
  expect(scroller.scrollTop).toBe(520)
  restoring = true
  scroller.scrollTop = 24
  await pane.pin()
  expect(scroller.scrollTop).toBe(24)
})
