import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { PhoneMarketplace } from '@/mobile/market/PhoneMarketplace'
import { PhoneMarketConnectorCatalog } from '@/mobile/market/PhoneMarketConnectorCatalog'
import type { PhoneConnectorPresentation } from '@/components/connections/OwnerConnectorsSettings'
import type { ConnectedApp } from '@/components/connections/connected-apps'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

vi.mock('@/lib/connectionBridge', async original => ({
  ...await original<object>(),
  useConnectionAuthority: () => ({ route: { mode: 'owner', epoch: '1', phase: 'stable', acceptingNewOperations: true } }),
}))

// Use the real catalog, installed-sheet back button and navigator. A short detail page
// makes the shared scroller clamp to zero, as when a long catalog is replaced.
const apps: ConnectedApp[] = Array.from({ length: 50 }, (_, i) => ({
  id: `item-${i}`, name: `Connector ${i}`, description: '', state: 'connected', saved: true,
}))
vi.mock('@/components/sessionpage/SessionSettingsSection', () => ({
  SessionSettingsSection: ({ context }: { context: { phoneConnectorCatalog?: PhoneConnectorPresentation; initialConnectorId?: string } }) =>
    context.phoneConnectorCatalog
      ? <PhoneMarketConnectorCatalog {...context.phoneConnectorCatalog} apps={apps} connectionKnown icon={() => null} />
      : <div data-testid="connector-detail">{context.initialConnectorId}</div>,
}))

it('returns from a short connector detail to the previous position in the installed catalog', async () => {
  const harness = createReactHarness()
  try {
    await page.viewport(390, 650)
    await renderWithAppProviders(harness, <PhoneMarketplace initialArea="connectors" installedOpen showMarketTabs onCloseInstalled={vi.fn()} />)
    const sheet = document.querySelector<HTMLElement>('[data-testid="phone-market-installed"]')!
    const row = () => sheet.querySelector<HTMLElement>('[data-testid="phone-market-connector-item-24"] button')
    await until('the installed connector list is visible', () => !!row())
    const scroller = sheet.querySelector<HTMLElement>('.gg-settings-body')!
    row()!.scrollIntoView({ block: 'center' })
    const before = scroller.scrollTop
    expect(before).toBeGreaterThan(0)
    await act(async () => row()!.click())
    expect(sheet.querySelector('[data-testid="connector-detail"]')?.textContent).toBe('item-24')
    expect(scroller.scrollTop).toBe(0)
    await act(async () => sheet.querySelector<HTMLButtonElement>('[data-slot="pane-header"] button')!.click())
    await until('the installed catalog returns', () => !!row())
    expect(scroller.scrollTop).toBe(before)
  } finally {
    await harness.cleanup()
  }
})
