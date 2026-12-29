import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { PersonContactProfileCard } from '@/components/contacts/ContactProfileCard'
import { ContactDetail } from '@/components/contacts/ContactDetail'
import { contact, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerContactsCatalog'
import '@/styles/tokens.css'
import '@/styles/desktop-shell.css'
import '@renderer/index.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/mobile/partners/partners.css'

vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'))

let h: ReturnType<typeof createReactHarness>
beforeEach(() => { h = createReactHarness() })
afterEach(() => h.cleanup())

it.each(['desktop', 'phone'])('edits a friend from the pencil on the %s profile', async (shell) => {
  const phone = shell === 'phone'
  await page.viewport(phone ? 390 : 900, 720)
  const updateContactAlias = vi.fn(async () => {})
  async function show(alias: string | null) {
    const friend = contact({ id: 'alice', avatar: null, alias })
    await renderWithAppProviders(h, phone
      ? <div data-phone-shell=""><ContactDetail contact={friend} groupChats={[]} onBack={vi.fn()} onSetAgentDesiredStatus={vi.fn()} /></div>
      : <PersonContactProfileCard contact={friend} />, { contacts: { updateContactAlias } })
  }

  await show('Alice')
  const input = page.getByTestId('contacts-detail-alias-input')
  await input.hover()
  const pencil = h.container.querySelector('.gg-c-cpane-alias svg')!
  await vi.waitFor(() => expect(getComputedStyle(pencil).opacity).toBe('1'))
  // Aim at the icon as a user would. Clicking the input directly would miss a pointer passing through the pencil.
  const icon = pencil.getBoundingClientRect()
  const frame = h.container.getBoundingClientRect()
  await userEvent.click(h.container, { position: { x: icon.left + icon.width / 2 - frame.left, y: icon.top + icon.height / 2 - frame.top } })
  expect(document.activeElement).toBe(input.element())

  await act(async () => {
    await input.fill('  小林  ')
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      input.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }))
    }
  })
  expect(document.activeElement).toBe(input.element())
  expect(updateContactAlias).not.toHaveBeenCalled()
  await act(async () => { await userEvent.keyboard('{Enter}') })
  expect(updateContactAlias).toHaveBeenCalledExactlyOnceWith('alice', '小林')

  await show('小林')
  await act(async () => {
    await input.fill('Discard')
    await userEvent.keyboard('{Escape}')
  })
  await expect.element(input).toHaveValue('小林')
  expect(updateContactAlias).toHaveBeenCalledTimes(1)
  await act(async () => {
    await input.fill('')
    await userEvent.keyboard('{Tab}')
  })
  expect(updateContactAlias).toHaveBeenNthCalledWith(2, 'alice', '')
  await show(null)
  await expect.element(input).toHaveValue('')
})
