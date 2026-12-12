import { afterEach, expect, it, vi } from 'vitest'
import { TabContent } from '@renderer/features/sessions/terminals/terminal-tab-view'
import type { TabContentProps } from '@renderer/features/tabs/core/tab-provider'
import { EmptyState } from '@renderer/lib/ui/empty-state'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import '@renderer/index.css'
import '@/styles/tokens.css'

let harness: ReturnType<typeof createReactHarness>
afterEach(() => harness?.cleanup())

it.each(['failed', 'removed'])('keeps the supplied icon for the %s terminal state', async state => {
  const retry = vi.fn()
  const resource = { session: null, isLoaded: true, terminal: state === 'failed' ? {} : undefined, failure: state === 'failed' ? 'Offline' : null, retry }
  const props = {
    ctx: { place: { kind: 'chat', chatId: 'room' } },
    host: { resolvedTabs: [{ tabId: 'tab', isActive: true, kind: 'terminal', resource }] },
  } as unknown as TabContentProps
  harness = createReactHarness()
  await harness.render(<TabContent {...props} />)
  const heading = harness.container.querySelector('h2')!
  expect(heading.parentElement!.querySelector('svg[aria-hidden=true]')?.getBoundingClientRect().width ?? 0).toBeGreaterThan(0)
  if (state === 'failed') {
    expect(heading.textContent).toBe('Offline')
    harness.container.querySelector('button')!.click()
    expect(retry).toHaveBeenCalledOnce()
  } else {
    expect(heading.nextElementSibling?.textContent).toBeTruthy()
    expect(harness.container.querySelector('button')).toBeNull()
  }
})

it('does not add an icon to a text-only empty state', async () => {
  harness = createReactHarness()
  await harness.render(<EmptyState label="Empty" />)
  expect(harness.container.querySelector('svg')).toBeNull()
})
