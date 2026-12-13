import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { NoticeHost } from '@/components/NoticeHost'
import { notify, dismissNotice } from '@/lib/notices'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'

function advance(ms: number) {
  for (let t = 0; t < ms; t += 10) act(() => { vi.advanceTimersByTime(10) })
}

async function tap(button: HTMLElement) {
  const rect = button.getBoundingClientRect()
  let x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
  for (let view: Window = window; view.frameElement; view = view.parent) {
    const frame = view.frameElement as HTMLElement, box = frame.getBoundingClientRect(), scale = box.width / frame.offsetWidth
    x = box.left + (x + frame.clientLeft) * scale
    y = box.top + (y + frame.clientTop) * scale
  }
  const input = cdp() as unknown as { send(method: string, params: object): Promise<void> }
  await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
  await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

it.each(['early', 'late', 'late without pointerup'])('notice action excludes auto-close during exit: %s', async mode => {
  const harness = createReactHarness()
  const action = vi.fn(), auto = vi.fn(), dismissed = vi.fn()
  const suppress = (event: PointerEvent) => event.stopImmediatePropagation()
  try {
    await page.viewport(900, 700)
    await harness.render(<NoticeHost />)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    act(() => { notify({ key: mode, title: mode, tier: 'warning', duration: 1400, onAutoClose: auto, onDismiss: dismissed, action: { label: 'Undo', onClick: action } }) })
    advance(mode === 'early' ? 200 : 1300)
    const button = document.querySelector<HTMLElement>('[data-sonner-toast] [data-action]')!
    await Promise.all(button.closest('[data-sonner-toast]')!.getAnimations().map(animation => animation.finished))
    if (mode === 'late without pointerup') window.addEventListener('pointerup', suppress, true)
    const clicks: boolean[] = []
    button.addEventListener('click', event => clicks.push(event.isTrusted))
    await act(() => tap(button))
    expect(clicks).toEqual([true])
    expect(action).toHaveBeenCalledTimes(1)
    advance(1600)
    expect(button.isConnected).toBe(false)
    expect(action).toHaveBeenCalledTimes(1)
    expect(auto).not.toHaveBeenCalled()
    expect(dismissed).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener('pointerup', suppress, true)
    vi.useRealTimers()
    act(() => { dismissNotice(mode) })
    harness.cleanup()
  }
})
