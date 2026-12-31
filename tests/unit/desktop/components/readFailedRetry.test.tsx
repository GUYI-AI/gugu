// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ReadFailed } from '@/components/ui/ReadFailed'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => true }))

afterEach(() => vi.useRealTimers())

it('leaves no wait behind when the failure leaves the screen during a retry', async () => {
  vi.useFakeTimers()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<ReadFailed kind="page" message="Not read" onRetry={() => {}} retryTestId="retry" />))
  const before = vi.getTimerCount()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="retry"]')!.click())
  expect(vi.getTimerCount()).toBeGreaterThan(before)
  await act(async () => root.unmount())
  expect(vi.getTimerCount()).toBe(before)
  host.remove()
})
