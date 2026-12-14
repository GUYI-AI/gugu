// @@@vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const accounts = vi.hoisted(() => [
  { id: 'personal', name: 'Personal', current: true, plan: 'ChatGPT Plus' },
  { id: 'work', name: 'Work', current: false, plan: 'ChatGPT Business' },
])
const live = vi.hoisted(() => ({ connectionAuth: {} as Record<string, { status: { kind: string } }> }))
const probed = vi.hoisted(() => [] as Array<string | undefined>)

vi.mock('@main/core/agents/harness-connections', () => ({ listSignedInCodexAccounts: async () => accounts }))
vi.mock('@main/core/agent-config/runtime-process/host', () => ({ readPublishedAgentConfig: async () => live }))
vi.mock('@main/core/agents/harness-model-catalog', () => ({
  getHarnessModelCatalog: async (_id: string, { connectionId }: { connectionId?: string }) => {
    probed.push(connectionId)
    if (!connectionId) return { kind: 'auth-required', authMethods: [], efforts: [], selectedEffort: null };
    const model = connectionId === 'work' ? { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' } : { id: 'gpt-6-luna', name: 'Luna' }
    const effort = connectionId === 'work' ? { id: 'high', name: 'High' } : { id: 'low', name: 'Low' }
    return { kind: 'ready', models: [model], selected: model.id, efforts: [effort], selectedEffort: effort.id }
  },
  lookupHarnessModelCatalog: async () => { throw new Error('not used when waiting') },

}))

const { readCodexModelCatalog } = await import('@main/core/agents/codex-subscription-catalog')

describe('Codex subscription model groups', () => {
  beforeEach(() => {
    live.connectionAuth = {}
    probed.length = 0
    accounts[0]!.current = true
    accounts[1]!.current = false
  })

  it('offers only the subscription in effect, labelled with its plan, without reading the other account', async () => {
    const { state } = await readCodexModelCatalog({ leg: 'acp' }, true)
    expect(state.subscriptionGroups?.map(({ connectionId, plan, models }) => [connectionId, plan, models.length])).toEqual([['personal', 'ChatGPT Plus', 1]])
    expect(probed).toEqual(['personal'])
  })

  it('uses the new current account for the default model and effort as well as model rows', async () => {
    accounts[0]!.current = false
    accounts[1]!.current = true
    const answer = await readCodexModelCatalog({ leg: 'acp' }, true)
    expect(answer).toMatchObject({ state: { kind: 'ready', selected: 'gpt-6.2-sol', selectedEffort: 'high' } })
    expect(probed).toEqual(['work'])
  })

  it('offers nothing once the subscription in effect is reported signed out, without reading its old directory', async () => {
    live.connectionAuth = { personal: { status: { kind: 'unauthenticated' } } }
    const { state } = await readCodexModelCatalog({ leg: 'acp' }, true)
    expect(state.subscriptionGroups).toBeUndefined()
    expect(probed).toEqual([undefined])
  })
})
