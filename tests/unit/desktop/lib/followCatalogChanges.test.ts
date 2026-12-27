// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { followCatalogChanges } from '../../../../apps/desktop/src/lib/agentModelReplicas'
import { platformCatalogStaleChannel } from '../../../../apps/desktop/src/session/shared/core/agents/platform-model'

const host = vi.hoisted(() => new Map<string, () => void>())
vi.mock('@renderer/lib/ipc', () => ({
  rpc: {}, rpcOn: vi.fn(),
  events: { on: (event: { name: string }, heard: () => void) => { host.set(event.name, heard); return () => host.delete(event.name) } },
}))
vi.mock('../../../../apps/desktop/src/lib/billing/useSpendingPower', () => ({ onPlanChange: () => () => undefined }))

it('reads the catalog again when the host saw a ticket refused for its model, until the reader leaves', () => {
  const refresh = vi.fn()
  const stop = followCatalogChanges(refresh)
  host.get(platformCatalogStaleChannel.name)!()
  expect(refresh).toHaveBeenCalledTimes(1)
  stop()
  expect(host.has(platformCatalogStaleChannel.name)).toBe(false)
})
