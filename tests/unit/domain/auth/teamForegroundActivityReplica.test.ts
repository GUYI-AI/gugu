// @vitest-environment jsdom
import { focusManager } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { followRendererSession, queryClient } from '@/lib/replica'
import { teamSeatForegroundActivity } from '@/features/team/replicas'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/features/team/runtime', () => ({ teamApi: { memberForegroundActivity: read } }))

it('reads the current member page every two minutes and immediately on return', async () => {
  vi.useFakeTimers()
  focusManager.setFocused(true)
  followRendererSession('SIGNED_IN', 'roster-member')
  read.mockResolvedValue({ 'visible-seat': null })
  const stop = teamSeatForegroundActivity.hold('team', 1, ['visible-seat'])
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)

    read.mockResolvedValueOnce(null) // An older server has no endpoint; do not keep polling it.
    focusManager.setFocused(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(read).toHaveBeenCalledTimes(2)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(3)
    expect(read.mock.calls.map(call => call[0])).toEqual(Array.from({ length: 3 }, () => ['visible-seat']))
    await vi.advanceTimersByTimeAsync(240_000)
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    stop()
    queryClient.clear()
    followRendererSession('SIGNED_OUT', null)
    focusManager.setFocused(undefined)
    vi.useRealTimers()
  }
})
