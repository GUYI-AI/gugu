import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import ComposerExpressionPicker from '@/components/chat/ComposerExpressionPicker'
import { EmojiQuickPicker } from '@/components/chat/EmojiQuickPicker'
import { Popover } from '@/components/ui/Popover'
import { findComposerFluentEmoji } from '@/lib/stickers/composerFluentEmojiCatalog'
import { readExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

const accountId = 'fluent-picker-fixture'
const preferenceKey = 'gugu:composer-expressions:1:' + accountId
const motion = (value?: 'reduce' | 'no-preference') => (cdp() as unknown as {
  send(method: string, params: object): Promise<unknown>
}).send('Emulation.setEmulatedMedia', {
  features: value ? [{ name: 'prefers-reduced-motion', value }] : [],
})
const playing = '[data-fluent-playing]'
let harness: ReturnType<typeof createReactHarness> | undefined

afterEach(async () => {
  harness?.cleanup()
  harness = undefined
  localStorage.removeItem(preferenceKey)
  await motion()
})

function fixture(onPick: (emoji: string) => void) {
  return <Popover.Root open modal={false}>
    <Popover.Trigger style={{ margin: 90 }}>Emoji fixture</Popover.Trigger>
    <ComposerExpressionPicker accountId={accountId} canStage={false} mobile={false} onClose={() => {}} onEmoji={onPick} onSticker={async () => false} />
  </Popover.Root>
}

it('searches the one expanded catalog by Unicode and labels while retaining the original choices', () => {
  const choices = findComposerFluentEmoji('')
  expect(choices).toHaveLength(103)
  expect(new Set(choices.map(({ emoji }) => emoji)).size).toBe(choices.length)
  for (const value of ['🥲', '⏳', '❓']) expect(choices.some(({ emoji }) => emoji === value)).toBe(true)
  for (const query of ['🎂', 'birthday cake', '生日蛋糕']) {
    expect(findComposerFluentEmoji(query).map(({ emoji }) => emoji)).toEqual(['🎂'])
  }
  expect(findComposerFluentEmoji('lol').map(({ emoji }) => emoji)).toContain('😂')
})

it('opens with stills, previews only the hovered cell, and preserves plain Unicode recents', async () => {
  await page.viewport(810, 650)
  await motion('no-preference')
  performance.clearResourceTimings()
  harness = createReactHarness()
  const onPick = vi.fn()
  await renderWithAppProviders(harness, fixture(onPick))
  const search = page.getByRole('searchbox')
  await search.fill('birthday cake')
  const cake = page.getByRole('button', { name: /add birthday cake to draft/i })
  await expect.element(cake).toBeVisible()
  expect(document.querySelector(playing)).toBeNull()
  expect(performance.getEntriesByType('resource').some(entry => entry.name.includes('.animated.webp'))).toBe(false)
  await cake.hover()
  await until('hover requests only the animated cake', () => document.querySelectorAll(playing + '[data-ready]').length === 1)
  await search.hover()
  await until('moving off the cell stops its animation', () => !document.querySelector(playing))
  await cake.click()
  expect(onPick).toHaveBeenCalledExactlyOnceWith('🎂')
  expect(readExpressionPreferences(accountId).recent).toEqual(['emoji:🎂'])
})

it('follows the real keyboard focus, then honours reduced motion', async () => {
  await page.viewport(810, 650)
  await motion('no-preference')
  harness = createReactHarness()
  await renderWithAppProviders(harness, fixture(vi.fn()))
  const search = page.getByRole('searchbox')
  await search.fill('birthday cake')
  await userEvent.keyboard('{ArrowDown}')
  await until('keyboard focus requests the preview', () => !!document.querySelector(playing + '[data-ready]'))
  await motion('reduce')
  await until('reduced motion drops the animation', () => !document.querySelector(playing))
  expect(document.querySelector('[data-fluent-still][data-ready]')).not.toBeNull()
})

it('keeps the existing quick reaction choice static even when hovered', async () => {
  await page.viewport(810, 650)
  await motion('no-preference')
  harness = createReactHarness()
  const onPick = vi.fn()
  await renderWithAppProviders(harness, <EmojiQuickPicker onPick={onPick} onClose={() => {}} />)
  const like = page.getByRole('button', { name: /👍.*like/i })
  await like.hover()
  await until('the reaction still is ready', () => !!harness!.container.querySelector('[data-fluent-still][data-ready]'))
  expect(harness.container.querySelector(playing)).toBeNull()
  await like.click()
  expect(onPick).toHaveBeenCalledExactlyOnceWith('👍')
})


it('uses the shared picker on the compact sheet with still-only entries', async () => {
  await page.viewport(390, 680)
  await motion('no-preference')
  harness = createReactHarness()
  const onPick = vi.fn()
  await renderWithAppProviders(harness, <ComposerExpressionPicker accountId={accountId} canStage={false} mobile
    onClose={() => {}} onEmoji={onPick} onSticker={async () => false} />)
  const search = page.getByRole('searchbox')
  await search.fill('🫣')
  const peeking = page.getByRole('button', { name: /add face with peeking eye/i })
  await expect.element(peeking).toBeVisible()
  await until('the static-only asset is decoded inside the sheet', () => !!document.querySelector('[data-fluent-still][data-ready]'))
  expect(document.querySelector(playing)).toBeNull()
  await peeking.click()
  await search.fill('❓')
  const question = page.getByRole('button', { name: /add question/i })
  await expect.element(question).toHaveTextContent('❓')
  await until('the old question mark uses its new still-only artwork', () => {
    const still = document.querySelector<HTMLImageElement>('[data-fluent-still][data-ready]')
    return Boolean(still?.src.includes('2753.static.webp'))
  })
  expect(document.querySelector(playing)).toBeNull()
  await question.click()
  expect(onPick.mock.calls).toEqual([['🫣'], ['❓']])
})
