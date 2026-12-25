import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { setupNavigationGuards } from '@renderer/app/view-registry'
import { openAppDetailLink } from '@renderer/features/apps/app-detail-link'
import { currentAppsLocation, openAppsLocation } from '@renderer/features/apps/apps-location'
import { AppsSettingsCard } from '@renderer/features/settings/components/AppsSettingsCard'
import { useParams } from '@renderer/lib/layout/navigation-provider'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

vi.mock('@/hooks/useSessionpageReveal', async load => ({ ...await load<object>(), revealSessionpage: () => {} }))

function Page() { useParams('apps'); return <AppsSettingsCard /> }

// The China edition has no skill market: an App link must not leave the Skills tab to draw it.
it('takes a shared App link to the Apps tab, wherever the page was last', async () => {
  const harness = createReactHarness()
  try {
    await page.viewport(1100, 700)
    setupNavigationGuards()
    for (const tab of ['skills', 'agents', 'connectors', 'market'] as const) {
      openAppsLocation({ tab })
      await openAppDetailLink({ kind: 'app-detail', extensionId: 'calendar' }, 'owner')
      expect(currentAppsLocation()).toMatchObject({ tab: 'market', detail: { extensionId: 'calendar' } })
    }
    // The main process as the China edition answers: nothing installed, and every market read refused.
    window.electronAPI = {
      invoke: async (channel: string) => {
        if (channel === 'extensions.list') return { success: true, data: { extensions: [], invalid: [] } }
        throw new Error('This edition has no App market.')
      },
      eventSend: () => {},
      eventOn: () => () => {},
      getPathForFile: () => '',
    } as unknown as typeof window.electronAPI
    openAppsLocation({ tab: 'skills' })
    await renderWithAppProviders(harness, <Page />)
    await openAppDetailLink({ kind: 'app-detail', extensionId: 'weather' }, 'owner')
    // There is no page for it: the link is dropped, and Installed shows instead of a market panel that cannot load.
    await until('the unreadable link is dropped', () => currentAppsLocation().tab === 'market' && !currentAppsLocation().detail)
    await until('the Apps tab is drawn', () => document.querySelector('[data-testid="apps-section-market"]')?.getAttribute('aria-pressed') === 'true')
    expect(document.querySelector('[data-testid="apps-open-market"]')).toBeNull()
    expect(document.querySelector('[data-testid="apps-market-panel"]')).toBeNull()
  } finally {
    await harness.cleanup()
  }
})
