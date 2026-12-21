// @vitest-environment jsdom
import { act, createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { afterPaint } from '@/lib/afterPaint'
import { MessageStarButton, MessageStars } from '@/components/chat/MessageStarButton'

const observed = vi.hoisted(() => vi.fn(() => ({ starred: false })))
vi.mock('@/components/chat/useMessageStarActions', () => ({ useMessageStarActions: observed }))

it('never joins the previous frame or starts a reader after leaving the chat', async () => {
  const ui = createReactHarness()
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
  const open = (id: string) => ui.render(createElement(MessageStars, { key: id, ready: true, children:
    createElement(MessageStarButton, { message: { id, chat_id: id, seq: 1 } }) }))
  const old = vi.fn()
  try {
    afterPaint(old).schedule()
    vi.advanceTimersToNextFrame()
    expect(old).not.toHaveBeenCalled()
    await open('room')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(old).toHaveBeenCalledTimes(1)
    expect(observed).not.toHaveBeenCalled()
    vi.advanceTimersToNextFrame()
    await open('topic')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(observed).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersToNextFrame(); vi.advanceTimersByTime(1) })
    expect(observed).toHaveBeenCalledTimes(1)
    expect(observed).toHaveBeenCalledWith(expect.objectContaining({ id: 'topic' }))
  } finally {
    vi.useRealTimers()
    ui.cleanup()
  }
})
