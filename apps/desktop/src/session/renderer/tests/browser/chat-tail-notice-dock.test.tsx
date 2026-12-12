import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatTailNotice } from '@/components/chat/ChatTailNotice'
import type { HistoryWindow } from '@/store/chatHistoryWindow'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => harness?.cleanup())

const newer = { hasNewer: true, newMessageCount: 3 } as HistoryWindow

it.each([60, 320])('keeps the new-messages pill above the running agents row and a %ipx composer', async (composerHeight) => {
  await page.viewport(1000, 800)
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column' })
  await renderWithAppProviders(harness, <>
    <div style={{ flex: '1', minHeight: 0 }} />
    <ChatTailNotice window={newer} onClick={() => {}} />
    <ChatBottomDock reserve={false} above={<div data-testid="running-row" style={{ height: 36 }} />}>
      <div style={{ height: composerHeight }} />
    </ChatBottomDock>
  </>)
  const notice = harness.container.querySelector<HTMLElement>('[data-testid="chat-tail-notice"]')!
  const running = harness.container.querySelector<HTMLElement>('[data-testid="running-row"]')!
  // The dock measures itself after layout; the pill reads that height.
  await until('the pill reads the dock height', () => notice.getBoundingClientRect().bottom <= running.getBoundingClientRect().top)
  expect(notice.getBoundingClientRect().bottom, 'the pill clears the running agents row').toBeLessThanOrEqual(running.getBoundingClientRect().top)
  expect(running.getBoundingClientRect().top - notice.getBoundingClientRect().bottom, 'and stays next to it').toBeLessThanOrEqual(16)
})
