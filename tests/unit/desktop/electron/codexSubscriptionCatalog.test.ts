// @@@vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const accounts = vi.hoisted(() => [
  { id: 'personal', name: 'Personal', current: true, plan: 'ChatGPT Plus' },
  { id: 'work', name: 'Work', current: false, plan: 'ChatGPT Business' },
])
const live = vi.hoisted(() => ({ connectionAuth: {} as Record<string, { status: { kind: string } }> }))
const probed = vi.hoisted(() => [] as string[])

vi.mock('@main/core/agents/harness-connections', () => ({ listSignedInCodexAccounts: async () => accounts }))
vi.mock('@main/core/agent-config/runtime-process/host', () => ({ readPublishedAgentConfig: async () => live }))
vi.mock('@main/core/agents/harness-model-catalog', () => ({
  getHarnessModelCatalog: async (_id: string, { connectionId }: { connectionId: string }) => {
    probed.push(connectionId)
    return { kind: 'ready', models: [{ id: 'gpt-6-luna', name: 'Luna' }], selected: null, efforts: [], selectedEffort: null }
  },
  lookupHarnessModelCatalog: async () => { throw new Error('not used when waiting') },
}))

const { readCodexSubscriptionCatalogs } = await import('@main/core/agents/codex-subscription-catalog')

describe('Codex subscription model groups', () => {
  beforeEach(() => {
    live.connectionAuth = {}
    probed.length = 0
  })

  it('offers only the subscription in effect, labelled with its plan, without reading the other account', async () => {
    const { groups } = await readCodexSubscriptionCatalogs({ leg: 'acp' }, true)
    expect(groups.map(({ connectionId, plan, models }) => [connectionId, plan, models.length])).toEqual([['personal', 'ChatGPT Plus', 1]])
    expect(probed).toEqual(['personal'])
  })

  it('offers nothing once the subscription in effect is reported signed out, without reading its old directory', async () => {
    live.connectionAuth = { personal: { status: { kind: 'unauthenticated' } } }
    const { groups } = await readCodexSubscriptionCatalogs({ leg: 'acp' }, true)
    expect(groups).toEqual([])
    expect(probed).toEqual([])
  })
})
