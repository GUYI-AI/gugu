// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followRendererSession } from '../../../../apps/desktop/src/lib/replica'
import { createReactHarness } from '../../../support/testHarness'

/** This desktop's integration list unreadable: said with a retry, ❌ an empty 「可用」 section as if nothing could be connected. */
const api = vi.hoisted(() => ({
  list: vi.fn(),
  checkAllConnections: vi.fn(async () => ({})),
  checkConfiguredConnections: vi.fn(async () => ({})),
}))
const host = vi.hoisted(() => ({ run: 0, value: null as null | Record<string, unknown> }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/library/library-host', () => ({
  isTooOld: () => false, useLibraryHost: () => host.value, keepLibraryHost: (h: unknown) => h, libraryHostOf: () => host.value, peekLibraryHost: () => host.value,
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/hooks/useGithubAccounts', () => ({ useGitHubAccounts: () => ({ state: 'unknown' }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/modal/modal-provider', () => ({ useShowModal: () => vi.fn() }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: vi.fn() }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/settings/components/use-library-sheet-selection', () => ({ useLibrarySheetSelection: () => [null, vi.fn()] }))

const { IntegrationsProvider } = await import('../../../../apps/desktop/src/session/renderer/features/integrations/integrations-provider')
const { default: IntegrationsCard } = await import('../../../../apps/desktop/src/session/renderer/features/settings/components/IntegrationsCard')

let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me')
  h = createReactHarness()
  host.run += 1
  host.value = { key: `local-${host.run}`, integrations: api }
  api.checkAllConnections.mockReset().mockResolvedValue({})
  api.checkConfiguredConnections.mockReset().mockResolvedValue({})
  api.list.mockReset().mockRejectedValue(new Error('main could not list them'))
})
afterEach(() => h.cleanup())

it('says the list could not be read, and its retry reads it', async () => {
  await h.render(<IntegrationsProvider><IntegrationsCard /></IntegrationsProvider>)
  const failed = () => h.container.querySelector('[data-read-failed]')
  await vi.waitFor(() => expect(failed()).not.toBeNull())
  api.list.mockResolvedValue([])
  ;(failed()!.querySelector('button') as HTMLButtonElement).click()
  await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2))
})


it('waits for saved connection data before grouping the available integrations', async () => {
  const configured = Promise.withResolvers<Partial<Record<string, boolean>>>()
  api.checkConfiguredConnections.mockReturnValue(configured.promise)
  const item = (id: string, name: string, agentUse?: boolean) => ({
    id,
    name,
    description: `${name} description`,
    features: [],
    icon: { kind: 'svg', variants: [] },
    auth: { methods: [] },
    agentUse,
  })
  api.list.mockResolvedValue([
    item('saved-service', 'Saved service', true),
    item('older-service', 'Older service'),
    item('ui-service', 'UI service', false),
  ])
  api.checkAllConnections.mockResolvedValue({
    'saved-service': { connected: false, error: 'Saved credentials expired' },
    'ui-service': { connected: false, error: 'No credentials' },
  })

  await h.render(<IntegrationsProvider><IntegrationsCard /></IntegrationsProvider>)
  const groups = () => [...h.container.querySelectorAll('section')]
    .map((section) => [...section.querySelectorAll('button')])
  await vi.waitFor(() => expect(groups()).toEqual([[]]))

  await act(async () => configured.resolve({ 'saved-service': true }))
  await vi.waitFor(() => {
    expect(groups().map((group) => group.length)).toEqual([1, 1, 1])
    const [saved, available, uiOnly] = groups()
    expect(saved?.[0]?.textContent).toContain('Saved service')
    expect(available?.[0]?.textContent).toContain('Older service')
    expect(uiOnly?.[0]?.textContent).toContain('UI service')
    expect(saved?.[0]?.querySelector('[aria-label*="Saved service"]')).not.toBeNull()
    expect(uiOnly?.[0]?.querySelector('[aria-label*="UI service"]')).toBeNull()
  })
})
