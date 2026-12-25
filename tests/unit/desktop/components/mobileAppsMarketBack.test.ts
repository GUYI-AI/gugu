// @vitest-environment jsdom
// An App's market page opened from its settings page on the phone: back returns to the settings page, as on the desktop.
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '../../../../apps/desktop/src/lib/replica'
import { createReactHarness } from '../../../support/testHarness'

const manifest = vi.hoisted(() => ({ id: 'notes', name: 'Notes', version: '1.0.0', apiVersion: 35, defaultLocale: 'en', permissions: { capabilities: [] }, contributes: { tabs: [] } }))
const refusal = vi.hoisted(() => ({ value: null as null | { label: string; message: string } }))
const market = vi.hoisted(() => ({ entries: [{ manifest, cloud: {}, ref: { extensionId: 'notes', version: '1.0.0' } }], featured: [] }))

vi.mock('../../../../apps/desktop/src/components/appSlot/phoneApps', () => ({
  PHONE_CAPABILITIES: [],
  phoneApps: {
    ready: async () => {}, reload: async () => {}, unreadable: () => null,
    market: { onRefreshed: () => () => {}, refresh: async () => ({ outcome: 'unchanged' }) },
  },
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../apps/desktop/src/session/renderer/features/apps/installed-apps')>(),
  useInstalledApps: () => ({ state: 'value', stale: false, error: null, value: { manifests: [manifest], unreadable: null, isEnabled: () => true, isPreinstalled: () => false, mainTabOf: () => null, withheld: () => refusal.value } }),
}))
// The catalog's reading, as the page reads it (`useReplica(phoneMarketCatalog, …)`).
vi.mock('../../../../apps/desktop/src/lib/replica', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/lib/replica')>()
  const useReplica = ((model, ...rest) => model === ('catalog' as never) ? { state: 'value', stale: false, error: null, value: market } : actual.useReplica(model, ...rest)) as typeof actual.useReplica
  return { ...actual, useReplica }
})
vi.mock('../../../../apps/desktop/src/components/settings/phoneMarketPage', () => ({
  PHONE_HOST: 'phone',
  phoneMarketCatalog: 'catalog',
  phoneProductApi: {},
  phoneMarketRows: (entries: unknown[]) => entries,
  useOfferedVersions: () => ({ state: 'value', stale: false, error: null, value: { offered: {}, gone: [] } }),
}))
vi.mock('../../../../apps/desktop/src/components/settings/AppsSection', () => ({
  AppsSection: ({ onManage }: { onManage: (id: string) => void }) => createElement('button', { 'data-testid': 'row', onClick: () => onManage('notes') }),
}))
vi.mock('../../../../apps/desktop/src/components/settings/PhoneAppManage', () => ({
  PhoneAppManage: ({ onViewInMarket }: { onViewInMarket: () => void }) => createElement('button', { 'data-testid': 'manage', onClick: onViewInMarket }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/features/apps/panel/app-product-page', () => ({
  AppProductPage: ({ onBack, backLabel }: { onBack: () => void; backLabel?: string }) => createElement('button', { 'data-testid': 'product', onClick: onBack }, backLabel ?? 'market'),
}))

const { MobileAppsSection } = await import('../../../../apps/desktop/src/components/settings/MobileAppsSection')

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); refusal.value = null })
afterEach(() => harness.cleanup())

const find = (id: string) => harness.container.ownerDocument.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (id: string) => { await act(async () => { find(id)!.click() }) }

it('back from the market page returns to the settings page it was opened from', async () => {
  await harness.render(createElement(QueryClientProvider, { client: queryClient, children: createElement(MobileAppsSection, { mode: 'installed' }) }))
  await click('row')
  await click('manage')
  expect(find('manage')).toBeNull()
  expect(find('product')?.textContent).not.toBe('market')
  await click('product')
  expect(find('product')).toBeNull()
  expect(find('manage')).not.toBeNull()
})

// The list answers "may I use it" before "do I have it": an App put in before the account refused it does not read as in.
it('an installed App the account may not use says so in the market list', async () => {
  refusal.value = { label: 'Not offered', message: 'Notes is not offered here.' }
  await harness.render(createElement(QueryClientProvider, { client: queryClient, children: createElement(MobileAppsSection, { mode: 'market' }) }))
  expect(find('phone-market-app-notes')?.textContent).toContain('Not offered')
})
