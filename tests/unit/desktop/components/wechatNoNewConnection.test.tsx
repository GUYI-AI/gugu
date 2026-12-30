// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followRendererSession, UNKNOWN, type Reading } from '../../../../apps/desktop/src/lib/replica'
import { connectedApps } from '../../../../apps/desktop/src/components/connections/connected-apps'
import type { ChatChannelsValue } from '../../../../apps/desktop/src/components/connections/connection-replicas'
import { createReactHarness } from '../../../support/testHarness'

/** WeChat takes no new connections: no market offers it, and it is listed only for an account that already has one. */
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

const connected = { kind: 'wechat', accountLabel: null, agentId: null, isDefault: true, connectedAt: '2026-11-30T00:00:00.000Z',
  health: { state: 'running' }, lastInboundAt: null, lastOutboundAt: null } as const

let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me')
  h = createReactHarness()
  host.value = { key: 'local', integrations: {
    list: async () => [{ id: 'notion', name: 'Notion', description: '', icon: null, auth: { methods: [] } }],
    checkAllConnections: async () => ({}), checkConfiguredConnections: async () => ({}),
  } }
})
afterEach(() => h.cleanup())

it.each([['no connection', []], ['a connection', [connected]]])('keeps WeChat out of the connector market with %s', async (_, list) => {
  channels.list.mockResolvedValue({ channels: list, kinds: ['wechat'] })
  await h.render(<IntegrationsProvider><IntegrationsCard market /></IntegrationsProvider>)
  await vi.waitFor(() => expect(h.container.querySelector('[data-testid="connector-market-card-notion"]')).not.toBeNull())
  await vi.waitFor(() => expect(channels.list).toHaveBeenCalled())
  expect(h.container.querySelector('[data-testid="connector-market-card-wechat"]')).toBeNull()
})

it('lists WeChat only for an account that has a connection', () => {
  const listed = (reading: Reading<ChatChannelsValue>) => connectedApps([], reading, id => id, '').map(app => app.state)
  const answer = (value: ChatChannelsValue): Reading<ChatChannelsValue> => ({ state: 'value', value, stale: false, error: null })
  expect(listed(UNKNOWN)).toEqual([])
  expect(listed({ state: 'error', error: new Error('unreachable') })).toEqual([])
  expect(listed(answer({ channels: [] }))).toEqual([])
  expect(listed(answer({ absent: true }))).toEqual([])
  expect(listed(answer({ channels: [connected] }))).toEqual(['connected'])
  expect(listed({ state: 'value', value: { channels: [connected] }, stale: true, error: new Error('unreachable') })).toEqual(['checkFailed'])
})
