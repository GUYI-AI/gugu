import { describe, expect, it, vi } from 'vitest'
import type { LiveSettingCapability } from '@gugu/session-core/agents/plugins'
import type { SessionOptionGroup, SessionpageSessionCreateModels } from '@gugu/session-core/session-record/contract'
import type { SessionModelMenu } from '@main/core/session-timeline/session-model-menu'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { PLATFORM_RATE_KEY } from '@/session/shared/platform-model-labels'
import { createModelName, createModelOptions, sessionModelView } from '@/components/session-watch/session-model-menu'

vi.mock('@/lib/billing/purchase', () => ({ useAccountCanPurchase: () => true }))

// 手机与桌面都用咕咕模型在前的单列表。咕咕条目使用目录名称和倍率，切换仍共用 planModelSwitch。

const codexModelSetting: LiveSettingCapability = {
  channel: 'provider-thread-settings',
  ack: 'ack-read-back',
  reloadRequired: false,
  recovery: 'none',
}

const platformModels = [
  { id: 'gpt-5.6-terra', displayName: 'GPT-5.6 Terra', creditMultiplier: 0.5, contextWindow: null, reasoningEfforts: null, requiresMembership: false, hidden: false },
  { id: 'glm-5.3', displayName: 'GLM-5.3', creditMultiplier: 0.35, contextWindow: null, reasoningEfforts: null, requiresMembership: false, hidden: false },
]

const ownTerra = { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', description: 'Older balanced model for straightforward work.' }

const rate = (multiplier: string) => translateSessionMessage(PLATFORM_RATE_KEY, { multiplier })
const gugu = (model: string) => translateSessionMessage('composer.platformModelShortName', { model })

describe('#6845 手机会话胶囊的模型那一档 = 桌面会话菜单', () => {
  // 平台会话里 Codex 自报的清单就是网关那一组,却顶着它自带的名字与说明(这正是 F58 分不清的来源)。
  const platformLive: SessionOptionGroup = {
    selected: 'gpt-5.6-terra',
    available: [{ ...ownTerra }, { id: 'glm-5.3', name: 'GLM-5.3' }],
  }
  const platformMenu: SessionModelMenu = {
    conversationSelection: { modelId: 'gpt-5.6-terra' },
    agentName: 'Codex',
    platformModels,
    ownCatalog: { kind: 'ready', models: [ownTerra], selected: 'gpt-5.6-terra', efforts: [], selectedEffort: null },
    ownAuth: { status: { kind: 'authenticated' }, login: null },
    liveSetting: codexModelSetting,
  }

  it('平台会话:单列表里先列咕咕目录的模型和倍率，再列自家目录', () => {
    const view = sessionModelView(platformMenu, platformLive)
    expect(view.groups.map((group) => group.label)).toEqual([''])
    const items = view.groups[0].items
    expect(items.slice(0, 2).map((item) => [item.id, item.name, item.description])).toEqual([
      ['platform:gpt-5.6-terra', 'GPT-5.6 Terra', rate('×0.5')],
      ['platform:glm-5.3', 'GLM-5.3', rate('×0.35')],
    ])
    expect(items.slice(2).map((item) => [item.id, item.name])).toEqual([['gpt-5.6-terra', 'GPT-5.6-Terra']])
    expect(view.selectedId).toBe('platform:gpt-5.6-terra')
    expect(items[0].shortName).toBe(gugu('GPT-5.6 Terra'))
    expect(items.map((item) => item.creditRate)).toEqual(['0.50x', '0.35x', undefined])
  })

  it('平台会话 + 自家登录已失效:自家那档与桌面菜单一样经 withAuthExpiry 落空,只剩咕咕那档', () => {
    const view = sessionModelView(
      { ...platformMenu, ownAuth: { status: { kind: 'unauthenticated', reason: 'expired' }, login: null } },
      platformLive
    )
    expect(view.groups.map((group) => group.label)).toEqual([''])
    expect(view.groups[0].items.map((item) => item.id)).toEqual(['platform:gpt-5.6-terra', 'platform:glm-5.3'])
  })

  it('平台会话:同一档当场换(下发活清单里的那个值),换到自己的模型要重开换计费路', () => {
    const view = sessionModelView(platformMenu, platformLive)
    expect(view.plan('platform:glm-5.3')).toEqual({ kind: 'hot', modelId: 'glm-5.3', wireValue: 'glm-5.3' })
    expect(view.plan('gpt-5.6-terra')).toMatchObject({ kind: 'reload', modelId: 'gpt-5.6-terra', source: 'harness' })
  })

  it('自己的会话:自家那档就是活清单,同一档当场换;换到咕咕的模型要重开', () => {
    const view = sessionModelView(
      { conversationSelection: null, agentName: 'Codex', platformModels, ownCatalog: null, ownAuth: null, liveSetting: codexModelSetting },
      { selected: 'gpt-5.6-terra', available: [{ ...ownTerra }, { id: 'gpt-6-astra', name: 'GPT-6-Astra' }] }
    )
    expect(view.groups[0].items.map((item) => item.id)).toEqual([
      'platform:gpt-5.6-terra', 'platform:glm-5.3', 'gpt-5.6-terra', 'gpt-6-astra',
    ])
    expect(view.selectedId).toBe('gpt-5.6-terra')
    expect(view.plan('gpt-6-astra')).toEqual({ kind: 'hot', modelId: 'gpt-6-astra', wireValue: 'gpt-6-astra' })
    expect(view.plan('platform:gpt-5.6-terra')).toMatchObject({ kind: 'reload', modelId: 'gpt-5.6-terra', source: 'platform' })
    expect(view.groups.flatMap((group) => group.items).some((item) => item.disabled)).toBe(false)
  })
})

describe('#6845 新建面(手机新建会话、无宿主 web 新建智能体)与桌面同一份装配', () => {
  const subscribedTerra = ownTerra.id
  const models: SessionpageSessionCreateModels = {
    harness: 'codex',
    transport: 'acp',
    models: [
      { ...ownTerra, id: subscribedTerra, description: 'ChatGPT Plus', subscription: true, source: 'harness' },
      { id: 'platform:gpt-5.6-terra', name: 'GPT-5.6 Terra', source: 'gugu', credit_multiplier: 0.5 },
    ],
    selected: null,
    efforts: [],
    selectedEffort: null,
    harnessState: 'ready',
    harnessReason: null,
    guguReason: null,
  }

  it('keeps old-host Codex options selectable by their original IDs, without exposing native rows', () => {
    const first = 'subscription:personal:gpt-5.6-terra'
    const second = 'subscription:work:gpt-5.6-terra'
    const legacy: SessionpageSessionCreateModels = { ...models, models: [
      { ...ownTerra, id: first, source: 'harness', description: 'ChatGPT Plus' },
      { ...ownTerra, id: second, source: 'harness', description: 'ChatGPT Business' },
      { ...ownTerra, source: 'harness' },
      { ...ownTerra, id: 'subscription:work:platform:luna', source: 'harness' },
    ] }
    const options = createModelOptions(legacy, 'Codex')
    expect(Object.keys(options)).toEqual([first, second])
    expect(options[first]?.tag).toBe('ChatGPT Plus')
    expect(options[second]?.tag).toBe('ChatGPT Business')
    expect(createModelName(legacy, second)).toBe(ownTerra.name)
  })

  it('两条同名只差一个连字符的模型:行的第二行与收起时的名字分得开', () => {
    const options = createModelOptions(models, 'Codex')
    // The host names the subscription in effect by its plan; the phone row carries it as the source tag.
    expect(options[subscribedTerra]).toMatchObject({ name: 'GPT-5.6-Terra', tag: 'ChatGPT Plus' })
    expect(options['platform:gpt-5.6-terra']).toMatchObject({
      name: 'GPT-5.6 Terra',
      description: rate('×0.5'),
    })
    expect(options['platform:gpt-5.6-terra']).not.toHaveProperty('groupLabel')
    expect(createModelName(models, subscribedTerra)).toBe('GPT-5.6-Terra')
    expect(createModelName(models, 'platform:gpt-5.6-terra')).toBe(gugu('GPT-5.6 Terra'))
    expect(createModelName(models, 'gone')).toBeNull()
  })

  // #7056 手机新建面与桌面同一份装配:要会员的、他在设置「模型」页关掉的都不进下拉。
  it('要会员的、关掉的平台模型不列', () => {
    const options = createModelOptions({
      ...models,
      models: [
        ...models.models,
        { id: 'platform:glm-5.3', name: 'GLM 5.3', source: 'gugu', credit_multiplier: 0.35, requires_membership: true },
        { id: 'platform:grok-4.5', name: 'Grok 4.5', source: 'gugu', hidden: true },
      ],
    }, 'Codex')
    expect(Object.keys(options)).toEqual(['platform:gpt-5.6-terra', subscribedTerra])
  })
})

describe('#7056 手机会话胶囊:正在用的那条要会员了也照列', () => {
  it('会员到期:别的会员模型不列,正在跑的那条留着(触发器写的就是它)', () => {
    const view = sessionModelView(
      {
        conversationSelection: { modelId: 'glm-5.3' },
        agentName: 'Codex',
        platformModels: [
          { ...platformModels[0], requiresMembership: true },
          { ...platformModels[1], requiresMembership: true },
        ],
        ownCatalog: null,
        ownAuth: null,
        liveSetting: codexModelSetting,
      },
      { selected: 'glm-5.3', available: [{ id: 'glm-5.3', name: 'GLM-5.3' }] }
    )
    const ids = view.groups.flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toContain('platform:glm-5.3')
    expect(ids).not.toContain('platform:gpt-5.6-terra')
    expect(view.selectedId).toBe('platform:glm-5.3')
  })
})

describe('gd#2054 Settings owns managed native API models', () => {
  const connection: import('@gugu/session-core/models/custom-model').CustomModelConnection = {
    id: '481825a8-60b9-4c83-8d1b-f104e3db0269', name: 'Relay', credentialRef: 'fixture', keySaved: true,
    preset: null, endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://relay.example.test/v1' }],
    models: [{ id: 'kept', label: 'Saved model' }], managedNativeHarnesses: ['codex'],
  }
  const customId = `custom:${connection.id}:kept`
  const native = { selected: 'extra', available: [{ id: 'extra', name: 'Running native model' }, { id: 'kept', name: 'Native duplicate' }] }
  const modelList: SessionpageSessionCreateModels = {
    harness: 'codex', transport: 'acp', models: native.available.map(model => ({ ...model, source: 'harness' })),
    selected: 'extra', efforts: [], selectedEffort: null, harnessState: 'ready', harnessReason: null, guguReason: null,
    customModels: [connection], modelProtocols: ['openai-responses'],
  }
  const menu: SessionModelMenu = {
    providerId: 'codex', agentName: 'Codex', conversationSelection: null, platformModels,
    ownCatalog: { kind: 'ready', models: native.available, selected: 'extra', efforts: [], selectedEffort: null },
    ownAuth: { status: { kind: 'authenticated', credentialKind: 'api-key' }, login: null },
    liveSetting: codexModelSetting, customModels: [connection], modelProtocols: ['openai-responses'],
  }

  it.each(['codex', 'claude'] as const)('%s creation uses only saved models for its imported API configuration', harness => {
    const connections = [{ ...connection, managedNativeHarnesses: [harness] }]
    const options = createModelOptions({ ...modelList, harness, customModels: connections }, harness)
    expect(Object.keys(options)).toEqual([customId])
    expect(options[customId].name).toBe('Saved model')
  })

  it('live sessions keep the running native name in the trigger, without offering the removed catalog again', () => {
    const view = sessionModelView(menu, native)
    const items = view.groups.flatMap(group => group.items)
    expect(items.filter(item => !item.hiddenFromPicker).map(item => item.id)).toEqual([
      'platform:gpt-5.6-terra', 'platform:glm-5.3', customId,
    ])
    expect(view.selectedId).toBe('extra')
    expect(items.find(item => item.id === view.selectedId)).toMatchObject({ name: 'Running native model', hiddenFromPicker: true })
    expect(items.find(item => item.id === customId)?.disabled).not.toBe(true)
  })

  it('#5808 a platform session still lists an account subscription when no connection manages that harness', () => {
    const view = sessionModelView({ ...menu, conversationSelection: { modelId: platformModels[0].id },
      ownAuth: { status: { kind: 'authenticated', credentialKind: 'subscription' }, login: null },
      customModels: [{ ...connection, managedNativeHarnesses: ['claude'] }],
      ownCatalog: { kind: 'ready', models: native.available, selected: 'extra', efforts: [], selectedEffort: null,
        subscriptionGroups: [{ connectionId: 'personal', name: 'Personal', current: true, plan: 'ChatGPT Plus', models: native.available }] },
    }, { selected: platformModels[0].id, available: [{ id: platformModels[0].id, name: 'Gateway catalog' }] })
    const items = view.groups.flatMap(group => group.items)
    expect(items.filter(item => item.subscription).map(item => [item.name, item.tag]))
      .toEqual([['Running native model', 'ChatGPT Plus'], ['Native duplicate', 'ChatGPT Plus']])
    expect(items.some(item => item.name === 'Gateway catalog')).toBe(false)
    expect(view.selectedId).toBe(`platform:${platformModels[0].id}`)
  })

  it('an unreadable or empty managed record never reintroduces its full native catalog', () => {
    for (const record of [{ ...connection, keySaved: false, keyUnreadable: true as const }, { ...connection, models: [] }]) {
      expect(createModelOptions({ ...modelList, customModels: [record] }, 'Codex')).toEqual({})
      const view = sessionModelView({ ...menu, customModels: [record] }, native)
      expect(view.groups.flatMap(group => group.items).find(item => item.id === 'extra'))
        .toMatchObject({ name: 'Running native model', hiddenFromPicker: true })
    }
  })

  it('keeps the running model name but hides native rows without an attributed connection', () => {
    const view = sessionModelView({ ...menu, customModels: [] }, native)
    const current = view.groups.flatMap(group => group.items).find(item => item.id === view.selectedId)
    expect(current).toMatchObject({ id: 'extra', name: 'Running native model', hiddenFromPicker: true })
    expect(view.groups.flatMap(group => group.items).some(item => item.id === 'kept')).toBe(false)
  })

  it('two saved configurations with the same model ID remain distinct choices', () => {
    const second = { ...connection, id: '9bd5f492-3f5b-4812-9dbd-845a6e3fae5e' }
    expect(Object.keys(createModelOptions({ ...modelList, customModels: [connection, second] }, 'Codex')))
      .toEqual([customId, `custom:${second.id}:kept`])
  })
})

describe('Q568 Codex conversations following the default subscription', () => {
  const id = 'gpt-6.2-sol'
  const model = { id, name: 'GPT-6.2-Sol', description: 'Sol with Fast' }
  const legacy = (account: string) => `subscription:${account}:${id}`
  const makeView = (current: string | undefined, bound?: string, accounts = ['a', 'b']) => {
    const available = [model, { id: 'default', name: 'Default', description: model.name }]
    const menu: SessionModelMenu = {
      conversationSelection: null, providerId: 'codex', agentName: 'Codex',
      platformModels: [], ownAuth: null, liveSetting: codexModelSetting,
      ...(bound ? { subscriptionModel: legacy(bound) } : {}),
      ownCatalog: { kind: 'ready', models: [], selected: id, efforts: [], selectedEffort: null,
        subscriptionGroups: accounts.map(account => ({
          connectionId: account, name: account.toUpperCase(), current: account === current, plan: 'ChatGPT Pro 200', models: available,
        })),
      },
    }
    const view = sessionModelView(menu, { selected: id, available })
    return { ...view, items: view.groups.flatMap(group => group.items) }
  }

  it('names and selects the only current account row using the reported bare id', () => {
    const view = makeView('a', undefined, ['a'])
    expect(view.selectedId).toBe(id)
    expect(view.items.find(item => item.id === view.selectedId)).toMatchObject({
      name: model.name, description: model.description, tag: 'ChatGPT Pro 200', groupLabel: 'A',
    })
    expect(view.items.some(item => item.id === legacy('a'))).toBe(false)
    expect(view.plan(id)).toEqual({ kind: 'hot', modelId: id, wireValue: id })
  })

  it('selects just the current account from equal names, then uses the new default after reopen', () => {
    for (const [current, other] of [['a', 'b'], ['b', 'a']]) {
      const view = makeView(current)
      expect(view.items.filter(item => item.id === view.selectedId)).toMatchObject([{ id, groupLabel: current.toUpperCase() }])
      expect(view.items.find(item => item.id === legacy(other))).toBeUndefined()
    }
  })

  it('ignores a stale account binding from an older host and follows the current account', () => {
    const view = makeView('b', 'a')
    expect(view.selectedId).toBe(id)
    expect(view.items.find(item => item.id === id)).toMatchObject({ groupLabel: 'B' })
    expect(view.plan(id)).toEqual({ kind: 'hot', modelId: id, wireValue: id })
  })

  it('resolves the current alias to its bare model and retains the group identity', () => {
    const { items } = makeView('a')
    expect(items.filter(item => item.aliasOf)).toMatchObject([{ id: 'default', aliasOf: id, groupLabel: 'A', hiddenFromPicker: true }])
  })

  it('does not assign a same-named model without a current account', () => {
    const { items } = makeView(undefined)
    expect(items.find(item => item.id === id)).toMatchObject({ hiddenFromPicker: true })
    expect(items.filter(item => item.subscription)).toEqual([])
  })
})
