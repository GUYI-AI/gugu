import { act, type ReactNode } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { queryClient } from '@/lib/replica'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { AddConnectorButton } from '@renderer/features/apps/panel/connector-market-page'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@renderer/features/apps/panel/app-store.css'

vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({
  useInstalledMachines: () => [{ id: 'local', label: 'This computer', isLocal: true, isOnline: true }],
}))
vi.mock('@/lib/connectionBridge', async original => ({
  ...await original<object>(),
  useConnectionAuthority: () => ({ route: { mode: 'legacy', epoch: '1', phase: 'stable', acceptingNewOperations: true } }),
}))
vi.mock('@/store/devicesContext', async original => ({
  ...await original<object>(), useDevicesStore: () => ({ devices: [] }),
}))
vi.mock('@/components/connections/useWechatApp', () => ({ useWechatApp: () => null }))
vi.mock('@renderer/features/integrations/integrations-provider', () => ({
  IntegrationsProvider: ({ children }: { children: ReactNode }) => children,
  useIntegrationsContext: () => ({
    configuredConnections: { github: true }, integrationById: {}, isIntegrationMutating: () => false,
    integrations: [{ id: 'github', name: 'GitHub', auth: { methods: [] } }],
  }),
}))
vi.mock('@renderer/features/library/routed-integrations-library-page', () => ({
  RoutedIntegrationsLibraryPage: ({ initialConnectorId }: { initialConnectorId?: string }) => <h3>{initialConnectorId ?? 'Manage'}</h3>,
}))
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  const rpc = { ...actual.rpc,
    agents: { ...actual.rpc.agents, listManagement: async () => [] },
    mcpLibrary: { list: async () => [], provided: async () => ({}) },
    skillLibrary: {
      projects: async () => [{ id: 'docs', name: 'Docs' }],
      projectMcp: async () => [{ folder: { path: '/docs' }, items: [{ readers: [], server: { name: 'Local docs', command: 'docs' } }] }],
    },
  }
  return { ...actual, rpc, rpcOn: () => rpc }
})

it.each([480, 800, 1080])('shares the top row with Add on installed connector pages at %d px', async width => {
  await page.viewport(width, 760)
  const view = createReactHarness()
  onTestFinished(() => { view.cleanup(); queryClient.clear() })
  view.container.className = 'gugu-skin emlight'
  view.container.style.width = `${width}px`
  await renderWithAppProviders(view, <SessionLocalizationProvider>
    <div className="mk"><MarketShell tabs={null} add={<AddConnectorButton />}>
      <InstalledManager section="connectors" place={{ direct: true }} onPlace={vi.fn()} onOpenAgent={vi.fn()} onOpenApp={vi.fn()} />
    </MarketShell></div>
  </SessionLocalizationProvider>)
  const find = (selector: string) => view.container.querySelector<HTMLElement>(selector)
  const toolbar = () => find('.mk-shell-bar')!
  const center = (node: HTMLElement) => {
    const box = node.getBoundingClientRect()
    expect(box.height).toBeGreaterThan(0)
    return box.top + box.height / 2
  }
  for (const [selector, title] of [
    ['[data-installed-id="integration:github"]', 'github'],
    ['[data-installed-id*="Local docs"]', 'Local docs'],
    ['.gg-installed-connector-footer button', 'Manage'],
  ] as const) {
    await until('the installed connector list', () => !!find(selector))
    const rowHeight = toolbar().getBoundingClientRect().height
    await act(async () => find(selector)!.click())
    expect(find('.gg-installed-connector-detail h3')?.textContent).toBe(title)
    const back = find('.mk-shell-back button')!
    expect(back).not.toBeNull()
    expect(back.getAttribute('aria-label')).toBeTruthy()
    expect(back.scrollHeight).toBeLessThanOrEqual(back.clientHeight)
    const picker = find('.mk-rail-button')!
    expect(back.getBoundingClientRect().left).toBeGreaterThanOrEqual(picker.getBoundingClientRect().right)
    expect(toolbar().scrollWidth).toBeLessThanOrEqual(toolbar().clientWidth)
    expect(center(back)).toBeCloseTo(center(find('.mk-shell-add button')!))
    expect(toolbar().getBoundingClientRect().height).toBe(rowHeight)
    expect(find('.mk-shell-search input')).toBeNull()
    await act(async () => back.click())
    expect(find('.mk-shell-search input')).not.toBeNull()
    expect(find('.mk-shell-tools button')).not.toBeNull()
    expect(find('.mk-shell-back button')).toBeNull()
  }
})
