// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useQuotaWindows } from '../../../../apps/desktop/src/components/settings/subscription-quota-windows'
import { createReactHarness } from '../../../support/testHarness'

const current = vi.hoisted(() => ({ now: 0 }))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({
  useSubscriptionUsage: () => ({
    state: 'value', value: { kind: 'windows', readAt: current.now, refreshError: 'test failed read', windows: [
      { windowMinutes: 300, usedPercent: 20, resetsAt: current.now + 1000 },
      { windowMinutes: 10_080, usedPercent: 40, resetsAt: current.now + 20_000 },
    ] },
  }),
}))

afterEach(() => vi.useRealTimers())

it('drops only the percentage whose reset elapsed while the shared reading stays unchanged', async () => {
  vi.useFakeTimers()
  current.now = Date.now()
  const h = createReactHarness()
  const Bars = () => useQuotaWindows(null, 'claude', 'fixture', true).windows.map(w => <div key={w.windowMinutes}>{w.usedPercent}%</div>)
  try {
    await h.render(<Bars />)
    expect(h.container.textContent).toBe('20%40%')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(h.container.textContent).toBe('40%')
    await act(async () => { await vi.advanceTimersByTimeAsync(19000) })
    expect(h.container.textContent).toBe('')
  } finally { h.cleanup() }
})
