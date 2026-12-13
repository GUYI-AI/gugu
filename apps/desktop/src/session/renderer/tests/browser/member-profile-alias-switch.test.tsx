import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MemberProfileCard, type MemberProfileCardModel } from '@/components/MemberProfileCard'
import { i18n } from '@/i18n'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'

vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))

// One popover card shows member after member (MemberProfilePopover): a draft, a pending save or a failure on A's
// alias must never reach B, and B's field must never write A's text into B's alias.
const person = (id: string): MemberProfileCardModel => ({
  id, displayName: id.toUpperCase(), type: 'human', role: 'member', avatar: null, email: null, bio: null,
  guguNumber: 1, profileScope: 'group', membership: 'current',
})
let h: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  h = createReactHarness()
  await page.viewport(900, 700)
  await i18n.changeLanguage('en-US')
})
afterEach(() => h.cleanup())

const field = () => h.container.querySelector<HTMLInputElement>('[data-profile-alias-input]')!
const show = (id: 'a' | 'b', alias: string, onSave: (alias: string) => Promise<void>) =>
  renderWithAppProviders(h, <MemberProfileCard member={person(id)} aliasControls={{ alias, onSave }} />, { contacts: {} })
const pending = () => {
  let settle!: { resolve: () => void; reject: (error: Error) => void }
  const promise = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
  return { promise, settle }
}

async function typeAndSubmit(text: string) {
  await userEvent.fill(field(), text)
  await userEvent.keyboard('{Enter}')
}

async function expectBClean(saveB: ReturnType<typeof vi.fn>, alias: string) {
  await vi.waitFor(() => expect(field().value).toBe(alias))
  expect(field().disabled).toBe(false)
  expect(field().getAttribute('aria-invalid')).toBeNull()
  await userEvent.click(field())
  await userEvent.keyboard('{Enter}')
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(saveB).not.toHaveBeenCalled()
}

it('switching without an edit shows B its own alias and writes nothing', async () => {
  const saveB = vi.fn(async () => {})
  await show('a', 'A saved', vi.fn(async () => {}))
  await show('b', 'B saved', saveB)
  await expectBClean(saveB, 'B saved')
})

it('a failure on A before the switch stays with A', async () => {
  const saveB = vi.fn(async () => {})
  await show('a', 'A saved', vi.fn(async () => { throw new Error('offline') }))
  await typeAndSubmit('Private A')
  await vi.waitFor(() => expect(field().getAttribute('aria-invalid')).toBe('true'))
  await show('b', 'B saved', saveB)
  await expectBClean(saveB, 'B saved')
})

it.each([
  ['rejects', false],
  ['succeeds', true],
])('A\'s save that %s after the switch does not reach B', async (_label, succeeds) => {
  const saveA = pending()
  const saveB = vi.fn(async () => {})
  await show('a', 'A saved', () => saveA.promise)
  await typeAndSubmit('Private A')
  await vi.waitFor(() => expect(field().disabled).toBe(true))
  await show('b', 'B saved', saveB)
  if (succeeds) saveA.settle.resolve()
  else saveA.settle.reject(new Error('offline'))
  await expectBClean(saveB, 'B saved')
})

it('equal aliases on A and B: a failure on A does not show on B', async () => {
  const saveB = vi.fn(async () => {})
  await show('a', 'Same', vi.fn(async () => { throw new Error('offline') }))
  await typeAndSubmit('Private A')
  await vi.waitFor(() => expect(field().getAttribute('aria-invalid')).toBe('true'))
  await show('b', 'Same', saveB)
  await expectBClean(saveB, 'Same')
})

it('a failed save is visible on the member card, not only in its title', async () => {
  await show('a', 'A saved', vi.fn(async () => { throw new Error('offline') }))
  const before = getComputedStyle(field()).textDecorationLine
  await typeAndSubmit('Private A')
  await vi.waitFor(() => expect(field().getAttribute('aria-invalid')).toBe('true'))
  expect(before).toBe('none')
  expect(getComputedStyle(field()).textDecorationLine).toBe('underline')
  expect(getComputedStyle(field()).borderTopWidth).toBe('0px')
})
