// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ComputerCheckout } from '../../../apps/desktop/src/components/billing/ComputerCheckout'

const fixture = vi.hoisted(() => ({ reading: {} as unknown }))

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../../../apps/desktop/src/i18n/registerCloudComputersCatalog', () => ({}))
vi.mock('../../../apps/desktop/src/components/cloudComputer/words', () => ({ usePlanWords: () => ({ name: (id: string) => id }) }))
vi.mock('../../../apps/desktop/src/lib/billing/myCloudComputer', () => ({
  myCloudComputer: { refresh: vi.fn() },
  useMyCloudComputer: () => fixture.reading,
}))
vi.mock('../../../apps/desktop/src/lib/devices/cloudComputer', () => ({ cloudComputer: { refresh: vi.fn() } }))
vi.mock('../../../apps/desktop/src/components/billing/Checkout', () => ({ Checkout: () => <div data-checkout="" /> }))

it('keeps the checkout when a reread fails over a value already read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const value = { onSale: [] }
  const draw = () => act(async () => root.render(<ComputerCheckout planId="plan" onDone={() => {}} />))
  fixture.reading = { state: 'value', value, stale: false, error: null }
  await draw()
  const checkout = host.querySelector('[data-checkout]')
  expect(checkout).not.toBeNull()
  fixture.reading = { state: 'value', value, stale: true, error: new Error('offline') }
  await draw()
  expect(host.querySelector('[data-checkout]')).toBe(checkout)
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
