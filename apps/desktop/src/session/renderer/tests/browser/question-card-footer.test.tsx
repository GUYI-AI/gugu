import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Settlement } from '@gugu/session-core/session-record/contract'
import { AgentQuestionCard } from '@/components/chat/AgentQuestionCard'
import { ConversationSettlements } from '@/components/chat/ConversationSettlements'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@renderer/index.css'
import '@/styles/tokens.css'

// The footer's five keys in English are wider than the card: they must wrap, not be cut off at its edge.
const settlement: Settlement = { itemId: 'footer', kind: 'question', state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null,
  canDiscuss: true, skippable: true, questions: [
    { question: 'Which order?', multiSelect: false, options: [{ optionId: 'a', name: 'Lakeside first' }] },
    { question: 'How should we roll back?', multiSelect: false, options: [{ optionId: 'b', name: 'Full rollback, all stores' }] },
  ] }
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined })

it.each([320, 402, 440])('%i wide: every footer key of the last question stays inside the card', async width => {
  await page.viewport(width, 844); setLocalePreference('en-US')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><AgentQuestionCard scope={`footer-${width}`} mobile settlement={settlement}
    respond={vi.fn()} onDiscuss={vi.fn()} /></LocalizationProvider>)
  await page.getByRole('button', { name: /Lakeside first/ }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect.element(page.getByRole('button', { name: 'Review answers' })).toBeVisible()
  const card = harness.container.querySelector('.agent-question-card')!.getBoundingClientRect()
  const keys = [...harness.container.querySelectorAll('.agent-question-card__footer button')]
  expect(keys.map(key => key.textContent)).toHaveLength(5)
  for (const key of keys) {
    const box = key.getBoundingClientRect()
    expect(box.right, `${key.textContent} ends inside the card`).toBeLessThanOrEqual(card.right)
    expect(box.left).toBeGreaterThanOrEqual(card.left)
  }
})

const tall: Settlement = { itemId: 'tall', kind: 'question', state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null,
  canDiscuss: true, skippable: true, questions: [{ question: 'What tone should the club newsletter have?', multiSelect: false,
    options: ['Formal', 'Playful', 'Plain', 'Warm'].map((name) => ({ optionId: name, name, description: 'How the newsletter reads' })) }] }

async function openOnPhone(height: number) {
  await page.viewport(375, height); setLocalePreference('en-US')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><ConversationSettlements sessionId={`tall-${height}`} settlements={{ tall }}
    runtime="acp" mobile busyItemId={null} respond={vi.fn()} /></LocalizationProvider>)
  await expect.element(page.getByRole('button', { name: 'Review answers' })).toBeVisible()
  const room = harness.container.querySelector('[data-conversation-settlements]')!
  const box = (selector: string) => [...harness!.container.querySelectorAll(selector)].map((element) => element.getBoundingClientRect())
  return { edge: room.getBoundingClientRect().bottom, options: box('.agent-question-card__option'), keys: box('.agent-question-card__footer')[0]! }
}

it("a phone's session page opens a four-choice card with three choices and every key in view", async () => {
  const { edge, options, keys } = await openOnPhone(770)
  expect(options[2]!.bottom).toBeLessThanOrEqual(keys.top)
  expect(keys.bottom).toBeLessThanOrEqual(edge)
})

it("a phone's session page keeps the keys of a card taller than its room in view", async () => {
  const { edge, keys } = await openOnPhone(500)
  const body = harness!.container.querySelector('.agent-question-card__body')!
  expect(body.scrollHeight, 'the choices do not all fit').toBeGreaterThan(body.clientHeight)
  expect(keys.bottom).toBeLessThanOrEqual(edge)
})

it("a phone's session page does not cover a written answer with the keys", async () => {
  await openOnPhone(500)
  await page.getByRole('button', { name: 'Write an answer' }).click()
  const written = harness!.container.querySelector('.agent-question-card__custom')!
  written.scrollIntoView({ block: 'end' })
  const keys = harness!.container.querySelector('.agent-question-card__footer')!.getBoundingClientRect()
  expect(written.getBoundingClientRect().bottom).toBeLessThanOrEqual(keys.top)
})
