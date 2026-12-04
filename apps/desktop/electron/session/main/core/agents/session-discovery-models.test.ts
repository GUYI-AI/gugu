import { describe, expect, it } from 'vitest'
import { subscriptionModelOptionId, type CustomModelConnection } from '@gugu/session-core/models/custom-model'
import { getPlugin } from './plugin-registry'
import { listModelsFrom } from './session-discovery'

const connection: CustomModelConnection = {
  id: '481825a8-60b9-4c83-8d1b-f104e3db0269', name: 'Saved relay', preset: null, credentialRef: 'fixture', keySaved: true,
  endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://relay.example.test/v1' }], models: [{ id: 'kept', label: 'Saved model' }],
  managedNativeHarnesses: ['codex'],
}
function catalog(connections: CustomModelConnection[], transport: 'acp' | 'pty' = 'acp', subscription = false) {
  return listModelsFrom({
    listOffered: () => [getPlugin('codex')], get: getPlugin,
    manager: { get: () => undefined, getAll: () => new Map(), getHostDependency: () => undefined },
    ensureProbed: async () => {}, assertLaunchable: async () => {}, getCustomModels: async () => connections,
    getModelCatalog: async () => ({ kind: 'ready', models: [{ id: 'extra', name: 'Extra' }, { id: 'kept', name: 'Native duplicate' }],
      selected: 'kept', efforts: [], selectedEffort: null,
      ...(subscription ? { subscriptionGroups: [{ connectionId: 'personal', name: 'Personal', current: true, plan: 'ChatGPT Plus',
        models: [{ id: 'kept', name: 'Subscription model' }] }] } : {}) }),
    getPlatformCatalog: async () => ({ catalogError: null, models: [{ id: 'kept', displayName: 'Platform model', creditMultiplier: 1,
      contextWindow: null, reasoningEfforts: null, requiresMembership: false, hidden: false }] }),
  }, 'codex', { transport })
}

describe('child-agent catalog uses the Settings-native model policy', () => {
  it.each(['acp', 'pty'] as const)('%s returns saved spawn-ready IDs and keeps platform billing separate', async transport => {
    const result = await catalog([connection], transport)
    const id = `custom:${connection.id}:kept`
    expect(result.models.map(model => model.id)).toEqual([id, 'platform:kept'])
    expect(result.models[0]).toMatchObject({ source: 'harness', name: 'Saved model' })
    expect(result.selected).toBe(id)
  })
  it('does not offer pending imports or the raw Codex catalog', async () => {
    for (const keySaved of [false, true]) {
      const result = await catalog([{ ...connection, pendingImport: true, keySaved }]);
      expect(result.models.map(model => model.id)).toEqual(['platform:kept']);
      expect(result.selected).toBeNull();
    }
  });
  it('offers signed-in account models with their own IDs even when no API is configured', async () => {
    const id = subscriptionModelOptionId('personal', 'kept')
    const result = await catalog([], 'acp', true)
    expect(result.models.map(model => model.id)).toEqual([id, 'platform:kept'])
    expect(result.models[0]).toMatchObject({ description: 'ChatGPT Plus' })
    expect(result.selected).toBe(id)
  })
  it('does not guess which API account to select when distinct saved configurations share a model ID', async () => {
    const second = { ...connection, id: '9bd5f492-3f5b-4812-9dbd-845a6e3fae5e' }
    const result = await catalog([connection, second])
    expect(result.models).toHaveLength(3)
    expect(result.selected).toBeNull()
  })
  it('does not offer unreadable keys, non-chat models or incompatible protocols to spawn', async () => {
    for (const record of [
      { ...connection, keySaved: false },
      { ...connection, models: [{ id: 'text-embedding-3-large' }] },
      { ...connection, endpoints: [{ protocol: 'gemini-generate-content' as const, baseUrl: 'https://relay.example.test' }] },
    ]) expect((await catalog([record])).models.map(model => model.id)).toEqual(['platform:kept'])
  })
})
