import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/styles/tokens.css'
import '@renderer/index.css'
import { SettingsSelectRow } from '@/components/chat/groupSettingsUi'

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup() })

it('a long description does not squeeze the dropdown until its choice is cut off', async () => {
  await page.viewport(1000, 700)
  harness = createReactHarness()
  harness.container.style.width = '360px'
  await renderWithAppProviders(harness, <SettingsSelectRow title="How to join"
    description="An admin must approve each request before the person can read or send anything here"
    value="approval" options={[['open', 'Anyone'], ['approval', 'Approval required']]} onChange={() => {}} />)
  const value = page.getByRole('combobox', { name: 'How to join' }).element().querySelector('[data-slot="select-value"]')!
  expect(value.textContent).toBe('Approval required')
  expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth)
})
