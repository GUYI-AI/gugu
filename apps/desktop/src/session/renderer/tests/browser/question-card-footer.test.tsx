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

it("a phone's session page shows the keys of a card taller than its room", async () => {
  await page.viewport(402, 600); setLocalePreference('en-US')
  harness = createReactHarness()
  const tall: Settlement = { itemId: 'tall', kind: 'question', state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null,
    questions: [{ question: 'Which tone?', multiSelect: false,
      options: ['Formal', 'Playful', 'Plain', 'Warm'].map((name) => ({ optionId: name, name, description: 'How the newsletter reads' })) }] }
  await renderWithAppProviders(harness, <LocalizationProvider><ConversationSettlements sessionId="tall" settlements={{ tall }}
    runtime="acp" mobile busyItemId={null} respond={vi.fn()} /></LocalizationProvider>)
  await expect.element(page.getByRole('button', { name: 'Review answers' })).toBeVisible()
  const room = harness.container.querySelector('[data-conversation-settlements]')!
  expect(room.scrollHeight, 'the card is taller than its room').toBeGreaterThan(room.clientHeight)
  const keys = harness.container.querySelector('.agent-question-card__footer')!.getBoundingClientRect()
  expect(keys.bottom).toBeLessThanOrEqual(room.getBoundingClientRect().bottom)
})
