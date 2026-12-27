// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANIMATION_WINDOW_SEEN_EVENT } from '@gugu/session-shared/animation-visibility'
import { SurfaceShown } from '@/lib/retainedSurface'
import { createReactHarness } from '../../../../../../../../../../../tests/support/testHarness'
import { useKeepPullRequestFresh } from './use-keep-pr-fresh'

const URL = 'https://github.com/acme/repo/pull/1'

function Probe({ refresh, isOpen }: { refresh: (url: string) => void; isOpen: boolean }) {
  return createElement('div', { ref: useKeepPullRequestFresh(refresh, URL, isOpen) })
}
const onPage = (refresh: (url: string) => void, shown = true) =>
  createElement(SurfaceShown, { shown }, createElement(Probe, { refresh, isOpen: true }))
/** What the desktop host says when a window is minimized, sent to the tray, or comes back. */
const seen = (target: Window, value: boolean) =>
  act(async () => { target.dispatchEvent(new CustomEvent(ANIMATION_WINDOW_SEEN_EVENT, { detail: value })) })
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })

describe('useKeepPullRequestFresh', () => {
  let harness: ReturnType<typeof createReactHarness>
  const refresh = vi.fn()
  beforeEach(() => { vi.useFakeTimers(); refresh.mockClear(); harness = createReactHarness() })
  afterEach(async () => { await seen(window, true); harness.cleanup(); vi.useRealTimers() })

  it('reads an open pull request at once and again while it stays on screen', async () => {
    await harness.render(createElement(Probe, { refresh, isOpen: true }))
    expect(refresh).toHaveBeenCalledExactlyOnceWith(URL)
    await wait(30_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    harness.cleanup()
    await wait(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('leaves a merged or closed pull request alone', async () => {
    await harness.render(createElement(Probe, { refresh, isOpen: false }))
    await wait(60_000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('reads nothing from a hidden page, and reads at once when the page is shown again', async () => {
    await harness.render(onPage(refresh, false))
    await wait(300_000)
    expect(refresh).not.toHaveBeenCalled()
    await harness.render(onPage(refresh, true))
    expect(refresh).toHaveBeenCalledOnce()
    await harness.render(onPage(refresh, false))
    await wait(300_000)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('reads nothing while the window is in the tray, and reads at once when it comes back', async () => {
    await harness.render(onPage(refresh))
    await seen(window, false)
    await wait(300_000)
    expect(refresh).toHaveBeenCalledOnce()
    await seen(window, true)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('goes by the window the pull request is in, not the main one', async () => {
    const frame = document.body.appendChild(document.createElement('iframe'))
    try {
      const other = frame.contentWindow!
      await harness.render(createPortal(createElement(Probe, { refresh, isOpen: true }), frame.contentDocument!.body))
      await seen(window, false)
      await wait(30_000)
      expect(refresh).toHaveBeenCalledTimes(2)
      await seen(other, false)
      await wait(300_000)
      expect(refresh).toHaveBeenCalledTimes(2)
    } finally {
      harness.cleanup()
      frame.remove()
    }
  })
})
