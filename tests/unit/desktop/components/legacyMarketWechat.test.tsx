// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followRendererSession, UNKNOWN, type Reading } from '../../../../apps/desktop/src/lib/replica'
import { connectedApps } from '../../../../apps/desktop/src/components/connections/connected-apps'
import type { ChatChannelsValue } from '../../../../apps/desktop/src/components/connections/connection-replicas'
import { createReactHarness } from '../../../support/testHarness'

/** WeChat is the account's, held by its cloud computer: the connector market of the `legacy` connection route lists it too. */
const channels = vi.hoisted(() => ({ list: vi.fn() }))
const host = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }))
vi.mock('@gugu/core/cloud/optionalServices', async (original) => ({ ...await original<object>(), capabilityOffered: async () => true }))
vi.mock('../../../../apps/desktop/src/lib/messages/chatChannels', () => ({ rendererChatChannelsClient: () => channels }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/library/library-host', () => ({
  isTooOld: () => false, useLibraryHost: () => host.value, keepLibraryHost: (h: unknown) => h, libraryHostOf: () => host.value, peekLibraryHost: () => host.value,
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/hooks/useGithubAccounts', () => ({ useGitHubAccounts: () => ({ state: 'unknown' }) }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/modal/modal-provider', () => ({ useShowModal: () => vi.fn() }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: vi.fn() }) }))

const { IntegrationsProvider } = await import('../../../../apps/desktop/src/session/renderer/features/integrations/integrations-provider')
const { default: IntegrationsCard } = await import('../../../../apps/desktop/src/session/renderer/features/settings/components/IntegrationsCard')

let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me')
  h = createReactHarness()
  host.value = { key: 'local', integrations: { list: async () => [], checkAllConnections: async () => ({}), checkConfiguredConnections: async () => ({}) } }
})
afterEach(() => h.cleanup())

it('lists WeChat in the legacy connector market', async () => {
  channels.list.mockResolvedValue({ channels: [], suggestedAgentId: null, kinds: ['wechat'] })
  await h.render(<IntegrationsProvider><IntegrationsCard market /></IntegrationsProvider>)
  await vi.waitFor(() => expect(h.container.querySelector('[data-testid="connector-market-card-wechat"]')).not.toBeNull())
})

it('leaves WeChat out only when the installation answered that it has none', () => {
  const listed = (reading: Reading<ChatChannelsValue>) => connectedApps([], reading, id => id, '').map(app => app.state)
  const answer = (value: ChatChannelsValue): Reading<ChatChannelsValue> => ({ state: 'value', value, stale: false, error: null })
  expect(listed(UNKNOWN)).toEqual(['checking'])
  expect(listed({ state: 'error', error: new Error('unreachable') })).toEqual(['checkFailed'])
  expect(listed(answer({ channels: [], suggestedAgentId: null, kinds: ['wechat'] }))).toEqual(['notConnected'])
  expect(listed(answer({ channels: [], suggestedAgentId: null, kinds: [] }))).toEqual([])
  expect(listed(answer({ absent: true }))).toEqual([])
})
