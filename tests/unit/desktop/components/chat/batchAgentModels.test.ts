// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readBatchModelMenu } from '@/components/chat/selection/batchAgentModels'

const reads = vi.hoisted(() => ({ harness: vi.fn(), catalog: vi.fn(), presence: vi.fn(), subscribe: vi.fn() }))
vi.mock('../../../../../apps/desktop/src/lib/agentPresenceStore', () => ({ getAgentPresenceSnapshot: reads.presence, subscribeAgentPresence: reads.subscribe }))
vi.mock('../../../../../apps/desktop/src/lib/agentModelSelection', async (original) => ({
  ...await original<typeof import('../../../../../apps/desktop/src/lib/agentModelSelection')>(),
  fetchSessionCreateModels: reads.harness, fetchPlatformModelCatalog: reads.catalog,
}))

const agents = ['a', 'b', 'c'].map((id) => ({ id, name: id, deviceId: 'mac', via: 'local' as const }))

beforeEach(() => {
  reads.harness.mockReset().mockResolvedValue({ harnessState: 'ready', models: [
    { source: 'harness', id: 'default', name: 'Default (recommended)', description: 'Opus 5.5 · most capable' },
    { source: 'harness', id: 'opus', name: 'Opus 5.5' },
  ] })
  reads.catalog.mockReset().mockResolvedValue([])
  reads.presence.mockReset().mockReturnValue({ payload: { agentType: 'claude-code' } })
  reads.subscribe.mockReset()
})

describe('the models a batch of agents can take', () => {
  it('reads a machine’s list and the catalog once for all its agents', async () => {
    await readBatchModelMenu(agents)
    expect(reads.harness).toHaveBeenCalledTimes(1)
    expect(reads.catalog).toHaveBeenCalledTimes(1)
  })

  it('waits for the first presence of an off-screen agent selected with Select All', async () => {
    const stop = vi.fn()
    reads.presence.mockReturnValueOnce(null)
    reads.subscribe.mockImplementation((_id, listener) => {
      queueMicrotask(() => {
        listener({ payload: null, error: null })
        listener({ payload: { agentType: 'claude-code' } })
      })
      return stop
    })
    const { groups, unread } = await readBatchModelMenu(agents)
    expect(unread).toEqual([])
    expect(groups[0]!.agents).toEqual(agents)
    expect(reads.subscribe).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledOnce()
    expect(reads.harness).toHaveBeenCalledTimes(1)
  })

  it('releases the temporary subscription if a host never answers', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn()
      reads.presence.mockReturnValue(null)
      reads.subscribe.mockReturnValue(stop)
      const pending = readBatchModelMenu(agents.slice(0, 1))
      await vi.runAllTimersAsync()
      expect((await pending).unread).toEqual(agents.slice(0, 1))
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists a model once, without the alias the agent’s own picker hides', async () => {
    const { groups } = await readBatchModelMenu(agents)
    expect(groups[0]!.choices.map((choice) => [choice.id, choice.name])).toEqual([['opus', 'Opus 5.5']])
  })

  it('keeps a group with nothing to pick, and says who is not signed in', async () => {
    reads.harness.mockResolvedValue({ harnessState: 'auth-required', models: [] })
    const { groups, unread } = await readBatchModelMenu(agents.slice(0, 1))
    expect(unread).toEqual([])
    expect(groups.map((group) => [group.choices.length, group.signedOut.map((agent) => agent.id)])).toEqual([[0, ['a']]])
  })
})
