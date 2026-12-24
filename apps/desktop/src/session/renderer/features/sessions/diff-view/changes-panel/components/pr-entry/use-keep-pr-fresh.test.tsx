// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../../../../../../../../../tests/support/testHarness'
import { useKeepPullRequestFresh } from './use-keep-pr-fresh'

const URL = 'https://github.com/acme/repo/pull/1'

function Probe({ refresh, isOpen }: { refresh: (url: string) => void; isOpen: boolean }) {
  useKeepPullRequestFresh(refresh, URL, isOpen)
  return null
}

describe('useKeepPullRequestFresh', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('reads an open pull request at once and again while it stays on screen', async () => {
    const harness = createReactHarness()
    const refresh = vi.fn()
    await harness.render(createElement(Probe, { refresh, isOpen: true }))
    expect(refresh).toHaveBeenCalledExactlyOnceWith(URL)
    vi.advanceTimersByTime(30_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    harness.cleanup()
    vi.advanceTimersByTime(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('leaves a merged or closed pull request alone', async () => {
    const harness = createReactHarness()
    const refresh = vi.fn()
    await harness.render(createElement(Probe, { refresh, isOpen: false }))
    vi.advanceTimersByTime(60_000)
    expect(refresh).not.toHaveBeenCalled()
    harness.cleanup()
  })
})
