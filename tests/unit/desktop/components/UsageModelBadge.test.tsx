// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ModelBadge } from '../../../../apps/desktop/src/components/usage/UsageParts'

const write = vi.hoisted(() => vi.fn(async (_text: string) => {}))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { writeClipboardText: write } }))

it('copies a usage badge once per Space, Enter or click without scrolling on Space', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    act(() => root.render(<ModelBadge model="test-model" icon="M" />))
    const badge = host.querySelector<HTMLElement>('[role="button"]')!
    badge.focus()
    const key = async (key: string, repeat = false) => {
      const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })
      await act(async () => { document.activeElement!.dispatchEvent(event) })
      return event.defaultPrevented
    }
    expect(await key('Tab')).toBe(false)
    expect(await key(' ')).toBe(true)
    expect(await key(' ', true)).toBe(true)
    expect(write.mock.calls).toEqual([['test-model']])
    await key('Enter')
    await act(async () => badge.click())
    expect(write.mock.calls).toEqual([['test-model'], ['test-model'], ['test-model']])
    // A copy that worked shows on the badge itself: a check mark takes the icon's place.
    expect(badge.querySelector('.na-badge-icon svg')).not.toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
