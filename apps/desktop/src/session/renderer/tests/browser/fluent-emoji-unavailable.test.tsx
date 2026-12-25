import { afterEach, expect, it, vi } from 'vitest'
import { FluentEmoji } from '@/components/chat/FluentEmoji'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

const missing = '/missing-animation.webp'
vi.mock('@gugu/session-chat-ui/fluent-emoji-assets', async importOriginal => {
  const actual = await importOriginal<typeof import('@gugu/session-chat-ui/fluent-emoji-assets')>()
  return { ...actual, fluentEmojiAsset: (unicode: string) => ({ ...actual.fluentEmojiAsset(unicode)!, animated: '/missing-animation.webp' }) }
})
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

it('keeps the still when the animation cannot be fetched, and does not ask for it again', async () => {
  const requests = () => performance.getEntriesByName(new URL(missing, document.baseURI).href, 'resource').length
  performance.clearResourceTimings() // loading the test page fills the buffer
  harness = createReactHarness()
  const preview = (active: boolean) => <FluentEmoji unicode="🎉" preview={active} />
  await renderWithAppProviders(harness, preview(true))
  await until('the failed animation is dropped', () => requests() > 0 && !harness!.container.querySelector('[data-fluent-playing]'))
  await until('the still is drawn', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(getComputedStyle(harness.container.querySelector('[data-fluent-still]')!).visibility).toBe('visible')
  await renderWithAppProviders(harness, preview(false))
  await renderWithAppProviders(harness, preview(true))
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(requests()).toBe(1)
})
