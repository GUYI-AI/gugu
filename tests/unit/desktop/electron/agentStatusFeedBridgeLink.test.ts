// The status feed is the signed-in account's process's (agentStatusFeedBridge.ts): a process started again counts its
// versions from the beginning, and what the one before said no longer holds.
import { expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  open: false,
  link: null as ((open: boolean) => void) | null,
  snapshot: { version: 0, entries: [] as unknown[] },
  written: [] as [string, string | null][],
}))
vi.mock('../../../../apps/desktop/src/platform/desktopIpc', () => ({
  desktopIpc: () => ({ eventOn: () => () => {}, invoke: async () => host.snapshot }),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/electron-api', () => ({
  localHostLinkOpen: () => host.open,
  onLocalHostLinkChange: (changed: (open: boolean) => void) => { host.link = changed; return () => {} },
}))
vi.mock('../../../../apps/desktop/src/lib/agentPresenceStore', () => ({
  setLocalAgentStatus: (agentId: string, local: { sessionId: string } | null) => { host.written.push([agentId, local?.sessionId ?? null]) },
}))
vi.mock('../../../../apps/desktop/src/lib/sessionpageAgentProjection', () => ({ parseProviderBlocker: () => null, parseProviderReviewGate: () => null }))

const { installAgentStatusFeedBridge } = await import('../../../../apps/desktop/src/lib/agents/agentStatusFeedBridge')

const snapshot = (version: number, sessionId: string) => ({
  version,
  entries: [{ agentUserId: 'a', sessionId, reading: null, unseen: false, reviewGate: null, providerBlocker: null, statusSourceFault: null, life: null }],
})

it('asks when the link opens, drops what it heard when the link closes, and takes the next process from the start', async () => {
  installAgentStatusFeedBridge()
  expect(host.written).toEqual([])
  host.snapshot = snapshot(40, 'first')
  host.link!(true)
  await vi.waitFor(() => expect(host.written).toEqual([['a', 'first']]))
  host.link!(false)
  expect(host.written.at(-1)).toEqual(['a', null])
  host.snapshot = snapshot(1, 'second')
  host.link!(true)
  await vi.waitFor(() => expect(host.written.at(-1)).toEqual(['a', 'second']))
})
