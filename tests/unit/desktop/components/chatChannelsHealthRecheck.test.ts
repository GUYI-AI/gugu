// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { ChatChannel } from '@gugu/core/cloud/chatChannels'

/**
 * The chat channels list is read again only while a channel's health will change by itself: every open desktop used to
 * read it every 10 s (and the cloud computer then read auth, the stored connections and the assistant for each).
 */
vi.mock('../../../../apps/desktop/src/lib/messages/chatChannels', () => ({ rendererChatChannelsClient: () => null }))
const { healthRecheck } = await import('../../../../apps/desktop/src/components/connections/connection-replicas')

const channel = (health: ChatChannel['health']): ChatChannel => ({
  kind: 'wechat', accountLabel: null, agentId: null, isDefault: true, connectedAt: '2026-11-30T00:00:00.000Z',
  health, lastInboundAt: null, lastOutboundAt: null,
})

it('does not read again while nothing is connected or every channel has settled', () => {
  expect(healthRecheck([])).toBe(false)
  expect(healthRecheck([channel({ state: 'running' })])).toBe(false)
  expect(healthRecheck([channel({ state: 'broken' })])).toBe(false)
})

it('reads again soon while the cloud computer is bringing a channel up or retrying it', () => {
  expect(healthRecheck([channel({ state: 'starting' })])).toBe(10_000)
  expect(healthRecheck([channel({ state: 'running' }), channel({ state: 'retrying', since: 1 })])).toBe(10_000)
})

it('reads a paused channel again when its pause ends', () => {
  const now = 1_000_000
  expect(healthRecheck([channel({ state: 'paused', until: now + 3_600_000 })], now)).toBe(3_600_000)
  expect(healthRecheck([channel({ state: 'paused', until: now - 5 })], now)).toBe(10_000)
})
