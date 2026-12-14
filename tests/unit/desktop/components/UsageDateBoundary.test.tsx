// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useCreditData, useUsageData } from '../../../../apps/desktop/src/components/usage/useUsageData'

const ends = vi.hoisted(() => new Map<string, string>())
vi.mock('../../../../apps/desktop/src/lib/replica', () => ({
  replica: (model: unknown) => model,
  useReplica: ({ name }: { name: string }, args: string[] | null) => {
    if (args?.[1]) ends.set(name, args[1])
    return { state: 'unknown' }
  },
}))
vi.mock('../../../../apps/desktop/src/lib/usage/cloud', () => ({}))
vi.mock('../../../../apps/desktop/src/lib/usage/sync', () => ({ canSyncLocalUsage: () => false }))
vi.mock('../../../../apps/desktop/src/lib/billing/useSpendingPower', () => ({
  useSpendingPower: () => ({ creditVersion: null, activityRevision: 0 }),
}))

function Page() {
  useUsageData({ userId: 'fixture', deviceId: null, wantPreviousYear: false })
  useCreditData('fixture')
  return null
}

it('moves both read windows at local midnight and catches up after sleep without remounting', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59))
  const root = createRoot(document.createElement('div'))
  const check = (day: string) => expect(Object.fromEntries(ends)).toEqual({ usageDays: day, creditDays: day })
  try {
    act(() => { root.render(<Page />) })
    check('2026-12-31')
    act(() => { vi.advanceTimersByTime(1000) })
    check('2027-01-01')
    vi.setSystemTime(new Date(2027, 0, 3, 9))
    act(() => { window.dispatchEvent(new Event('focus')) })
    check('2027-01-03')
  } finally {
    act(() => { root.unmount() })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
