import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { fluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'
import { FluentEmoji } from '@/components/chat/FluentEmoji'
import { MessageBody } from '@/components/chat/MessageBody'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { ReactionBar } from '@/components/chat/ReactionBar'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

type Cdp = { send(method: string, params: object): Promise<unknown> }
const motion = (value?: 'reduce' | 'no-preference') => (cdp() as unknown as Cdp).send('Emulation.setEmulatedMedia', {
  features: value ? [{ name: 'prefers-reduced-motion', value }] : [],
})
const receivedUrl = (unicode: string) => new URL(fluentEmojiAsset(unicode)!.animated, document.baseURI).href
const received = (unicode: string) => performance.getEntriesByName(receivedUrl(unicode), 'resource')
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(async () => {
  harness?.cleanup()
  harness = undefined
  document.getSelection()?.removeAllRanges()
  await motion()
})

function body(content: string, compact = false, streaming = false) {
  return <MessageBody message={message({ content, content_type: 'text' })}
    compact={compact} isGroup={false} streaming={streaming} time={null} senderName="" />
}

function selectText(element: Element) {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selected = document.getSelection()!
  selected.removeAllRanges()
  selected.addRange(range)
  return selected.toString()
}

it('reacts using exact Unicode and semantic button state, with a still image and a native fallback', async () => {
  await page.viewport(760, 480)
  performance.clearResourceTimings()
  harness = createReactHarness()
  const onToggle = vi.fn()
  await renderWithAppProviders(harness, <ReactionBar isMine={false} onToggle={onToggle} reactions={[
    { emoji: '❤️', my_reaction: true, count: 2 },
    { emoji: '🫣', my_reaction: false, count: 1 },
  ]} />)
  const reaction = page.getByRole('button', { name: /^❤️\s*2$/ })
  await expect.element(reaction).toHaveAttribute('aria-pressed', 'true')
  await until('Fluent still decoded', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(harness.container.querySelector('[data-fluent-still]')?.getAttribute('aria-hidden')).toBe('true')
  expect(selectText(harness.container.querySelector('[data-fluent-unicode]')!)).toBe('❤️')
  await reaction.click()
  expect(onToggle).toHaveBeenCalledWith('❤️')
  await expect.element(page.getByRole('button', { name: /^🫣\s*1$/ })).toHaveAttribute('aria-pressed', 'false')
  expect(harness.container.querySelectorAll('[data-fluent-still]')).toHaveLength(1)
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received('❤️')).toHaveLength(0)
})

it.each([false, true])('plays the large standalone glyph only within the scroll viewport; compact=%s', async compact => {
  const glyph = compact ? '😍' : '🎉'
  await page.viewport(compact ? 390 : 760, 480)
  await motion('no-preference')
  performance.clearResourceTimings()
  harness = createReactHarness()
  await renderWithAppProviders(harness, <div style={{ height: 140, overflowY: 'auto' }} data-fluent-scroll>
    <div style={{ height: 340 }} />
    {body(glyph, compact)}
    <div style={{ height: 340 }} />
  </div>)
  const pane = harness.container.querySelector<HTMLElement>('[data-fluent-scroll]')!
  await until('offscreen still loaded', () => !!pane.querySelector('[data-fluent-still][data-ready]'))
  expect(pane.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received(glyph)).toHaveLength(0)
  pane.scrollTop = 300
  await until('visible animated file decoded', () => !!pane.querySelector('[data-fluent-playing][data-ready]'))
  const icon = pane.querySelector('[data-fluent-size="large"]')!
  expect(icon.getBoundingClientRect().width).toBeGreaterThan(40)
  expect(icon.textContent).toBe(glyph)
  expect(selectText(icon.querySelector('[data-fluent-unicode]')!)).toBe(glyph)
  expect(getComputedStyle(icon.querySelector('[data-fluent-playing]')!).visibility).toBe('visible')
  expect(getComputedStyle(icon.querySelector('[data-fluent-still]')!).visibility).toBe('hidden')
  expect(received(glyph).length).toBeGreaterThan(0)
  pane.scrollTop = 0
  await until('scrolling away releases the animated image', () => !pane.querySelector('[data-fluent-playing]'))
  expect(getComputedStyle(icon.querySelector('[data-fluent-still]')!).visibility).toBe('visible')
  pane.scrollTop = 300
  await until('animation can run again when shown', () => !!pane.querySelector('[data-fluent-playing][data-ready]'))
  await motion('reduce')
  await until('system changes reduce motion while the page is mounted', () => !pane.querySelector('[data-fluent-playing]'))
  expect(pane.querySelector('[data-fluent-still][data-ready]')).not.toBeNull()
})

it('does not load animation on an initially reduced-motion page', async () => {
  await motion('reduce')
  const glyph = '🥹'
  performance.clearResourceTimings()
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(glyph))
  await until('visible still ready with reduced motion', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(received(glyph)).toHaveLength(0)
})

it.each([
  ['hi 😀', 'hi 😀'], ['😀 😀', '😀 😀'], ['😀😀', '😀😀'], ['`😀`', '😀'],
  ['[😀](https://example.invalid/)', '😀'], ['😀\u200d😀', '😀\u200d😀'], ['😀 ', '😀'],
  ['🫡', '🫡'], ['❤', '❤'], ['👍🏿', '👍🏿'],
])('leaves %s to the existing system emoji / Markdown path', async (source, visible) => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, body(source))
  await until('original Markdown text', () => harness!.container.textContent?.includes(visible) ?? false)
  expect(harness.container.querySelector('.gg-md')).not.toBeNull()
  expect(harness.container.querySelector('.gg-fluent-emoji')).toBeNull()
})

it('does not treat a single glyph in an in-flight streaming prefix as a settled message', async () => {
  harness = createReactHarness()
  await renderWithAppProviders(harness, body('😀', false, true))
  await until('streaming message text', () => !!harness!.container.querySelector('.gg-md'))
  expect(harness.container.querySelector('.gg-fluent-emoji')).toBeNull()
})

it('keeps the picker still while idle, plays on interaction intent, and releases without remounting the still', async () => {
  await motion('no-preference')
  const glyph = '🎂'
  performance.clearResourceTimings()
  harness = createReactHarness()
  const preview = (active: boolean) => <FluentEmoji unicode={glyph} preview={active} />
  await renderWithAppProviders(harness, preview(false))
  await until('picker still ready', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  const still = harness.container.querySelector('[data-fluent-still]')
  expect(received(glyph)).toHaveLength(0)
  await renderWithAppProviders(harness, preview(true))
  await until('picker intent can load animation', () => !!harness!.container.querySelector('[data-fluent-playing][data-ready]'))
  await renderWithAppProviders(harness, preview(false))
  expect(harness.container.querySelector('[data-fluent-playing]')).toBeNull()
  expect(harness.container.querySelector('[data-fluent-still]')).toBe(still)
})

it.each([false, true])('keeps the actual message timestamp clear of the large emoji; compact=%s', async compact => {
  await page.viewport(compact ? 390 : 760, 540)
  await motion('reduce')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <MessageBubble msg={message({ content: '😀', created_at: '2026-12-09T08:00:00Z' })}
    onReaction={vi.fn()} onQuote={vi.fn()} onForward={vi.fn()} onDelete={vi.fn()} compactMobile={compact} hideAvatar />)
  await until('real message bubble has its still image and timestamp', () =>
    !!harness!.container.querySelector('[data-fluent-still][data-ready]') && !!harness!.container.querySelector('[data-message-time]'))
  const icon = harness.container.querySelector('[data-fluent-size="large"]')!
  const timestamp = harness.container.querySelector('[data-message-time]')!
  expect(timestamp.hasAttribute('data-inline')).toBe(false)
  expect(timestamp.getBoundingClientRect().top).toBeGreaterThanOrEqual(icon.getBoundingClientRect().bottom)
})
