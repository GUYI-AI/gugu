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
  const select = harness.container.querySelector('select')!
  const free = select.cloneNode(true) as HTMLSelectElement
  free.style.position = 'absolute'
  free.style.maxWidth = 'none'
  harness.container.append(free)
  expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(free.getBoundingClientRect().width - 0.5)
})
