// @vitest-environment jsdom
// The custom model dialog as it is: the forms it opens, what Test connection asks and says, what Save refuses and what it
// sends, request by request and in order. Every request is compared whole, so building them elsewhere must send the same.
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import type { CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config'
import { providerPresets } from '@gugu/session-core/models/provider-presets'
import { clickElement, createNode, createReactHarness, deferred, typeInto } from '../../../support/testHarness'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { customModels } from '../../../../apps/desktop/src/session/renderer/features/sessions/session-config/custom-models'
import { ModelImportDialog } from '../../../../apps/desktop/src/components/settings/ModelImportDialog'
import { CustomModelDialog } from '../../../../apps/desktop/src/components/settings/CustomModelDialog'

const h = vi.hoisted(() => {
  const answer = (data: unknown) => Promise.resolve({ success: true, data })
  const defaults = () => ({
    /** When set, the settings process hands over no client until it settles. */
    clientAnswer: null as Promise<never> | null,
    detect: (_input: unknown): Promise<unknown> => answer({ endpoints: [], models: [], failures: [{ step: 'models', reason: 'no-list' }] }),
    test: (_input: unknown): Promise<unknown> => answer({ kind: 'unlisted', reason: 'no-list' }),
    save: (input: unknown): Promise<unknown> => answer(input),
    refresh: (): Promise<void> => Promise.resolve(),
    /** What the computer reports of its agents. */
    agents: [] as unknown[],
  })
  /** Every request made of the settings process, and every reread of the saved list, in order. */
  const state = { calls: [] as unknown[][], machines: [] as (string | null)[], answer, defaults, ...defaults() }
  const client = {
    detectCustomModelProtocols: (input: unknown) => { state.calls.push(['detect', input]); return state.detect(input) },
    testCustomModel: (input: unknown) => { state.calls.push(['test', input]); return state.test(input) },
    saveCustomModel: (input: unknown) => { state.calls.push(['save', input]); return state.save(input) },
    lookupCustomModelEfforts: ({ ids }: { ids: string[] }) => {
      state.calls.push(['efforts', ids])
      return answer(ids.map(id => ({ id, result: { kind: 'not-found' } })))
    },
    listCustomModels: () => { state.calls.push(['list']); return answer([]) },
  }
  return Object.assign(state, { client })
})
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: (machine: string | null) => { h.machines.push(machine); return h.clientAnswer ?? Promise.resolve(h.client) },
}))
vi.mock('@renderer/lib/stores/agent-replicas', async (importOriginal) => {
  const { replica } = await import('@/lib/replica')
  return {
    ...await importOriginal<typeof import('../../../../apps/desktop/src/session/renderer/lib/stores/agent-replicas')>(),
    agentsMetadata: replica({ name: 'dialogTestAgents', scope: 'device', fresh: 0, read: async (_device: string, _machine: string | null) => h.agents }),
  }
})
vi.mock('@renderer/lib/stores/use-agents', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../apps/desktop/src/session/renderer/lib/stores/use-agents')>(),
  useAgents: () => ({ state: 'value', value: [], stale: false, error: null }),
}))

const answer = h.answer
const refused = (message: string) => Promise.resolve({ success: false, error: { message } })
const never = () => new Promise<never>(() => {})
const probe = (over: Partial<CustomModelProtocolProbe> = {}): CustomModelProtocolProbe => ({ endpoints: [], models: [], failures: [], ...over })

const ID = '481825a8-60b9-4c83-8d1b-f104e3db0269'
const ROUTE = 'd5bd45f0-f968-4df8-bf00-e7d303cab020'
const ADDRESS = 'https://relay.test/v1'
const CHAT = { protocol: 'openai-chat-completions', baseUrl: ADDRESS } as const
const RESPONSES = { protocol: 'openai-responses', baseUrl: ADDRESS } as const
const ANTHROPIC = { protocol: 'anthropic-messages', baseUrl: 'https://relay.test' } as const
const DEEPSEEK = [{ protocol: 'openai-chat-completions', baseUrl: 'https://api.deepseek.com' }]
const zhipu = providerPresets.find(({ id }) => id === 'zhipu')!
const saved = (over: Partial<CustomModelConnection> = {}): CustomModelConnection => ({
  id: ID, name: 'Relay', credentialRef: 'ref', keySaved: true, confirmedAt: 1, preset: null, endpoints: [CHAT], models: [{ id: 'm1' }], ...over,
})
/** A platform connection: its address is the preset's, so nothing asks which protocols it takes. */
const deepseek = (over: Partial<CustomModelConnection> = {}) => saved({
  name: 'DeepSeek', preset: 'deepseek', endpoints: [{ protocol: 'openai-chat-completions', baseUrl: 'https://api.deepseek.com/chat/completions' }],
  models: [{ id: 'deepseek-chat' }], ...over,
})
/** The address check that names the edited model with the saved key. */
const named = { connectionId: ID, baseUrl: ADDRESS, modelId: 'm1' }
/** One model's form saves this for a saved model whose settings were left as they opened. */
const formEntry = (id: string, over: Record<string, unknown> = {}) => ({
  id, toolCall: true, image: true, thinking: true, thinkingOnly: false, thinkingOptional: true, fast: false, efforts: [], defaultEffort: undefined,
  contextWindow: undefined, maxOutput: undefined, contextLengths: undefined, defaultContextLength: undefined, ...over,
})

const PROBE_TIMEOUT = 'The address did not answer within 25 seconds. Check the address and model name, or try again.'
const LIMIT_INVALID = 'Enter a number of tokens such as 300K or 1M, or leave it empty for the provider default.'
const MAX_OVER_INPUT = 'Max context cannot be larger than the input limit 128K.'
const NO_ANSWER = 'The settings service did not answer.'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.useFakeTimers()
  setLocalePreference('en-US')
  h.calls.length = 0
  h.machines.length = 0
  Object.assign(h, h.defaults())
  harness = createReactHarness()
  vi.spyOn(customModels, 'refresh').mockImplementation((...args: unknown[]) => { h.calls.push(['refresh', ...args]); return h.refresh() })
})
afterEach(() => {
  harness.cleanup()
  vi.useRealTimers()
})

const flush = () => act(async () => {})
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const open = async (props: Record<string, unknown> = {}) => {
  const onClose = vi.fn()
  await harness.render(createNode(CustomModelDialog, { machine: null, onClose, ...props }))
  return onClose
}
const q = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const field = (id: string) => q<HTMLInputElement>(id)!
const button = (id: string) => q<HTMLButtonElement>(id)!
const isChecked = (id: string) => q(id)!.querySelector('[data-slot="checkbox"]')!.hasAttribute('data-checked')
const title = () => document.querySelector('[data-slot="dialog-title"]')?.textContent
const providerName = () => q('custom-model-provider')!.querySelector('.gg-model-provider-option > span:last-child')!.textContent
const testResult = () => q('custom-model-test-result')?.textContent
const failure = () => q('custom-model-save-failure')?.textContent
/** A limit's own preset button, beside its field. */
const limitPreset = (key: string, text: string) =>
  [...field(`custom-model-${key}`).closest('label')!.querySelectorAll('button')].find(element => element.textContent === text)!
const type = (id: string, text: string) => typeInto(field(id), text)
const click = clickElement
/** Submits the form as Save does, so the dialog's own checks are what refuses, not the browser's required fields. */
const submit = async () => {
  await act(async () => { document.getElementById('custom-model-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
}
/** Names a model by hand in a connection's model list, as when its address lists none. */
const addByName = async (name: string) => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Model name"]')!
  await typeInto(input, name)
  await click([...input.parentElement!.querySelectorAll('button')].find(element => element.textContent === 'Add model')!)
}
const since = (from: number) => h.calls.slice(from)

describe('the forms it opens', () => {
  it('adds a custom connection: address, key and the models its address lists, reading nothing before both are given', async () => {
    await open()
    expect(title()).toBe('Add model')
    expect(providerName()).toBe('Custom')
    expect(field('custom-model-address-0').value).toBe('')
    const key = field('custom-model-key')
    expect([key.type, key.required, key.placeholder, key.value]).toEqual(['password', true, 'Enter your API key', ''])
    expect(document.querySelector('[aria-label="Show key"]')).not.toBeNull()
    expect(q('custom-model-picker')).not.toBeNull()
    expect(q('custom-model-name')).toBeNull()
    expect(q('custom-model-advanced')).toBeNull()
    expect(q('custom-model-custom-protocol')).toBeNull()
    expect(button('custom-model-test').disabled).toBe(true)
    expect(button('custom-model-save').disabled).toBe(false)
    await advance(1_000)
    expect(h.calls).toEqual([])
  })

  it('adds an API key for the first platform, whose address is the platform’s own', async () => {
    await open({ group: 'api' })
    expect(title()).toBe('Add API key')
    expect(providerName()).toBe('Zhipu Open Platform')
    expect(q('custom-model-address-0')).toBeNull()
    expect(q('custom-model-picker')).not.toBeNull()
    expect(q('custom-model-advanced')).toBeNull()
    expect(field('custom-model-key').required).toBe(true)
  })

  it('signs in with no account chosen until a row is picked: three rows, only Cancel, no form', async () => {
    await open({ group: 'coding-plan' })
    expect(title()).toBe('Sign in')
    expect(['codex', 'claude', 'antigravity'].map(id => q(`subscription-plan-${id}`) !== null)).toEqual([true, true, true])
    expect(q('custom-model-provider')).toBeNull()
    expect(document.getElementById('custom-model-form')).toBeNull()
    expect(q('custom-model-save')).toBeNull()
    expect([...document.querySelectorAll('.gg-model-dialog-footer button')].map(element => element.textContent)).toEqual(['Cancel'])
    expect(h.calls).toEqual([])
  })

  it('a picked row goes to that account’s own sign-in', async () => {
    await open({ group: 'coding-plan' })
    await click(button('subscription-plan-claude'))
    expect(title()).toBe('Sign in to Claude subscription')
    // The row is the account's mark and its name; the mark's svg title is no part of the name.
    expect(q('subscription-plan-account')!.querySelector('.gg-model-provider-option > span:last-child')!.textContent).toBe('Claude subscription')
    expect(q('subscription-plan-claude')).toBeNull()
    expect(document.getElementById('custom-model-form')).toBeNull()
    expect(document.body.textContent).toContain('This plan cannot be signed in on this device right now.')
    expect(h.calls).toEqual([])
  })

  it('edits one model of a saved connection with what was saved, looking up the named model', async () => {
    await open({
      machine: 'device-1', modelId: 'm1', connection: saved({
        discovered: { source: 'shell-env', keyLast4: 'abcd' },
        models: [{
          id: 'm1', toolCall: false, image: false, thinkingOptional: false, efforts: ['low', 'high'], defaultEffort: 'low',
          contextWindow: 1_000_000, maxOutput: 16_384, contextLengths: [300_000, 600_000], defaultContextLength: 300_000,
        }, { id: 'm2' }],
      }),
    })
    expect(title()).toBe('Edit model')
    expect(providerName()).toBe('Custom')
    expect(field('custom-model-address-0').value).toBe('https://relay.test')
    const key = field('custom-model-key')
    expect([key.type, key.required, key.placeholder, key.value]).toEqual(['password', false, '••••••••abcd', ''])
    expect(document.querySelector('[aria-label="Show key"]')).toBeNull()
    expect(field('custom-model-name').value).toBe('m1')
    expect(['tool-call', 'image', 'thinking', 'thinking-only', 'thinking-optional', 'fast', 'custom-protocol'].map(id => isChecked(`custom-model-${id}`)))
      .toEqual([false, false, true, false, false, false, false])
    expect(['low', 'medium', 'high', 'xhigh', 'max'].map(level => isChecked(`custom-model-effort-${level}`))).toEqual([true, false, true, false, false])
    expect(q('custom-model-default-effort')!.textContent).toBe('Low')
    expect(['contextWindow', 'maxOutput', 'maxContext'].map(key => field(`custom-model-${key}`).value)).toEqual(['1M', '16K', '600K'])
    expect(q('custom-model-recognized')!.textContent).toBe('Recognized: takes OpenAI Chat')
    expect(button('custom-model-test').disabled).toBe(false)
    expect(h.calls).toStrictEqual([['efforts', ['m1']]])
    expect(new Set(h.machines)).toEqual(new Set(['device-1']))
  })

  it('manages the models of a saved connection, and Save waits for a change', async () => {
    await open({ manageCatalog: true, connection: saved({ models: [{ id: 'a', maxOutput: 8_192 }, { id: 'b' }], disabledModels: [{ id: 'c', image: false }] }) })
    expect(title()).toBe('Edit model')
    expect([...q('custom-model-picker')!.querySelectorAll('span[title]')].map(chip => chip.getAttribute('title'))).toEqual(['a', 'b'])
    expect(q('custom-model-name')).toBeNull()
    expect(q('custom-model-fast')).not.toBeNull()
    expect(button('custom-model-save').disabled).toBe(true)
    await type('custom-model-key', 'sk-new')
    expect(button('custom-model-save').disabled).toBe(false)
  })

  it.each(['manual add', 'confirmed edit'] as const)('%s only offers manual model entry when its list is unavailable', async form => {
    h.detect = () => answer(probe({ endpoints: [CHAT], models: ['m1', 'm2'] }))
    await open({ manageCatalog: true, connection: form === 'confirmed edit' ? saved() : undefined })
    if (form === 'manual add') {
      expect(q('custom-model-connection-name')).toBeNull()
      await type('custom-model-address-0', ADDRESS)
      await type('custom-model-key', 'sk-typed')
    } else {
      // V3: Your models → saved custom channel → Edit model retains its Name field.
      expect(field('custom-model-connection-name').value).toBe('Relay')
    }
    await advance(400)
    expect(q('custom-model-add-all')).not.toBeNull()
    expect(document.querySelector('input[aria-label="Model name"]')).toBeNull()
  })

  it('offers the models the address lists while its protocols are still asked, and adds them all at once', async () => {
    h.detect = (input) => (input as { listOnly?: boolean }).listOnly ? answer(probe({ models: ['a', 'b', 'c', 'd'] })) : never()
    await open({ manageCatalog: true, connection: saved({ models: [{ id: 'b' }] }) })
    await advance(400)
    const picker = q('custom-model-picker')!.closest('.gg-model-field')!
    expect(picker.querySelector('[role="status"]')).toBeNull()
    const chips = () => [...q('custom-model-picker')!.querySelectorAll('span[title]')].map(chip => chip.getAttribute('title'))
    expect(chips()).toEqual(['b'])
    await click(button('custom-model-add-all'))
    expect(chips()).toEqual(['b', 'a', 'c', 'd'])
    expect(button('custom-model-add-all').disabled).toBe(true)
  })

  it('says it is reading the models until the address lists any, and offers no add-all before', async () => {
    h.detect = never
    await open({ manageCatalog: true, connection: saved({ models: [{ id: 'b' }] }) })
    await advance(400)
    expect(q('custom-model-picker')!.closest('.gg-model-field')!.querySelector('[role="status"]')!.textContent).toBe('Reading models…')
    expect(q('custom-model-add-all')).toBeNull()
  })
})

describe('Test connection', () => {
  it.each([
    ['an address that took a protocol', probe({ endpoints: [RESPONSES], models: ['m1'] }), 'Connected'],
    ['a listed model the address does not offer', probe({ models: ['m1', 'm2'], unserved: [CHAT], failures: [{ step: 'openai-chat-completions', reason: 'model-not-found' }] }), 'This address does not offer m1 for this key.'],
    ['a listed model every protocol answered with an error', probe({ models: ['m1', 'm2'], failures: [{ step: 'openai-chat-completions', reason: 'refused' }] }), 'This address answered a request to m1 with an error.'],
    ['a public list whose requests refuse the key', probe({ models: ['m1'], failures: [{ step: 'openai-chat-completions', reason: 'unauthorized' }, { step: 'openai-responses', reason: 'refused' }] }), 'This address refused the key.'],
    ['a relay that does not serve the model', probe({ failures: [{ step: 'openai-chat-completions', reason: 'model-not-found' }], unserved: [CHAT] }), 'This address does not offer m1 for this key.'],
    ['a check that ran out of time', probe({ failures: [{ step: 'models', reason: 'no-list' }, { step: 'openai-responses', reason: 'timeout' }] }), PROBE_TIMEOUT],
    ['a refused key', probe({ failures: [{ step: 'models', reason: 'unauthorized' }] }), 'This address refused the key.'],
    ['an unresolvable host', probe({ failures: [{ step: 'models', reason: 'dns' }] }), 'Cannot resolve this hostname.'],
    ['an address that answered with no list', probe({ failures: [{ step: 'models', reason: 'no-list' }] }), 'This provider does not list its models. Enter model names below.'],
  ])('asks a saved address about the named model with the saved key, and says %s', async (_case, found, said) => {
    await open({ machine: 'device-1', connection: saved(), modelId: 'm1' })
    h.detect = () => answer(found)
    const from = h.calls.length
    await click(button('custom-model-test'))
    expect(since(from)).toStrictEqual([['detect', named]])
    expect(new Set(h.machines)).toEqual(new Set(['device-1']))
    expect(testResult()).toBe(said)
    expect(field('custom-model-key').getAttribute('aria-invalid')).toBe(said === 'Connected' ? null : 'true')
  })

  it('says under the address what the test found there', async () => {
    await open({ connection: saved(), modelId: 'm1' })
    expect(q('custom-model-recognized')!.textContent).toBe('Recognized: takes OpenAI Chat')
    h.detect = () => answer(probe({ endpoints: [RESPONSES], models: ['m1'] }))
    await click(button('custom-model-test'))
    expect(q('custom-model-recognized')!.textContent).toBe('Recognized: takes OpenAI Responses')
  })

  it('asks a new address with the typed key and no model while none is checked, and typing clears the answer', async () => {
    await open()
    await type('custom-model-address-0', 'https://relay.test/v1/chat/completions')
    await type('custom-model-key', 'sk-typed')
    h.detect = () => answer(probe({ failures: [{ step: 'models', reason: 'dns' }, { step: 'openai-chat-completions', reason: 'dns' }] }))
    const from = h.calls.length
    await click(button('custom-model-test'))
    expect(since(from)).toStrictEqual([['detect', { apiKey: 'sk-typed', baseUrl: ADDRESS }]])
    expect(testResult()).toBe('Cannot resolve this hostname.')
    await type('custom-model-key', 'sk-other')
    expect(testResult()).toBeUndefined()
  })

  it('waits for a host that never answers no longer than the check’s deadline and five seconds', async () => {
    await open({ connection: saved(), modelId: 'm1' })
    h.detect = never
    await click(button('custom-model-test'))
    expect(button('custom-model-test').textContent).toBe('Testing…')
    expect(button('custom-model-test').disabled).toBe(true)
    await advance(29_999)
    expect(testResult()).toBeUndefined()
    await advance(1)
    expect(testResult()).toBe(PROBE_TIMEOUT)
    expect(button('custom-model-test').textContent).toBe('Test connection')
  })

  it.each([
    ['a refused saved key as one to replace', { kind: 'unlisted', reason: 'unauthorized' }, 'This address refused the key; enter a new one.'],
    ['a listed model', { kind: 'listed', models: ['deepseek-chat'] }, 'Connected'],
    ['a connected model', { kind: 'connected' }, 'Connected'],
    ['a listed model it does not offer', { kind: 'model-refused', reason: 'model-not-found', models: ['deepseek-chat'] }, 'This address does not offer deepseek-chat for this key.'],
    ['a model answered with an error', { kind: 'model-refused', reason: 'refused', models: [] }, 'This address answered a request to deepseek-chat with an error.'],
    ['an address failure as what is known of a platform', { kind: 'unlisted', reason: 'dns' }, 'Could not read the model list.'],
    ['a timeout', { kind: 'unlisted', reason: 'timeout' }, 'The connection timed out.'],
    ['no list', { kind: 'unlisted', reason: 'no-list' }, 'This provider does not list its models. Enter model names below.'],
  ])('tests a platform connection by its endpoints and the named model with the saved key, and says %s', async (_case, result, said) => {
    await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    h.test = () => answer(result)
    const from = h.calls.length
    await click(button('custom-model-test'))
    expect(since(from)).toStrictEqual([['test', { connectionId: ID, endpoints: DEEPSEEK, modelId: 'deepseek-chat' }]])
    expect(testResult()).toBe(said)
  })

  it('tests a platform connection with a typed key in place of the saved one, and says its refusal plainly', async () => {
    await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    await type('custom-model-key', 'sk-new')
    h.test = () => answer({ kind: 'unlisted', reason: 'unauthorized' })
    const from = h.calls.length
    await click(button('custom-model-test'))
    expect(since(from)).toStrictEqual([['test', { apiKey: 'sk-new', endpoints: DEEPSEEK, modelId: 'deepseek-chat' }]])
    expect(testResult()).toBe('This address refused the key.')
  })

  it('tests a new platform key against every endpoint of the platform, naming no model', async () => {
    await open({ group: 'api' })
    await type('custom-model-key', 'sk-new')
    h.test = () => answer({ kind: 'listed', models: ['glm-5'] })
    const from = h.calls.length
    await click(button('custom-model-test'))
    expect(since(from)).toStrictEqual([['test', { apiKey: 'sk-new', endpoints: zhipu.endpoints }]])
    expect(testResult()).toBe('Connected')
  })

  it('says the address check’s refusal worded in English in the person’s words, and any other failure as it came', async () => {
    await open({ connection: saved(), modelId: 'm1' })
    h.detect = () => refused('An API key is required on this device')
    await click(button('custom-model-test'))
    expect(testResult()).toBe('Enter the API key first.')
    h.detect = () => Promise.reject(new Error('socket hang up'))
    await click(button('custom-model-test'))
    expect(testResult()).toBe('socket hang up')
  })

  it('says the endpoints test’s refusal worded in English in the person’s words', async () => {
    await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    h.test = () => refused('API key is unavailable on this device')
    await click(button('custom-model-test'))
    expect(testResult()).toBe('Enter the API key first.')
  })
})

describe('Save refuses', () => {
  it('an address the form cannot use, before asking anything', async () => {
    await open({ connection: saved(), modelId: 'm1' })
    await type('custom-model-address-0', 'https://relay.test/v1?key=1')
    const from = h.calls.length
    await submit()
    expect(failure()).toBe('Enter an http(s) address, such as https://api.example.com.')
    expect(since(from)).toEqual([])
  })

  it('one model’s form with no model name, before asking anything', async () => {
    await open({ connection: saved({ models: [] }) })
    const from = h.calls.length
    await submit()
    expect(failure()).toBe('Select at least one model')
    expect(since(from)).toEqual([])
  })

  it('a limit it cannot read, after checking the unchecked address with the named model', async () => {
    await open({ connection: saved(), modelId: 'm1' })
    await type('custom-model-maxOutput', '12 tokens')
    expect(field('custom-model-maxOutput').getAttribute('aria-invalid')).toBe('true')
    h.detect = () => answer(probe({ endpoints: [CHAT] }))
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([['detect', named]])
    expect(failure()).toBe(LIMIT_INVALID)
  })

  it('a max context larger than the input limit', async () => {
    await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await click(limitPreset('contextWindow', '128K'))
    // The presets stop at the input limit; a larger value typed and submitted from the field is refused, naming the limit.
    await type('custom-model-maxContext', '300K')
    const from = h.calls.length
    await submit()
    expect(since(from)).toEqual([])
    expect(failure()).toBe(MAX_OVER_INPUT)
    expect(button('custom-model-save').textContent).toBe('Save')
  })

  it('a route the address cannot serve without its own address, then saves it with one', async () => {
    const onClose = await open({ connection: saved({ routes: [{ id: ROUTE, incoming: 'any', outgoing: 'anthropic-messages' }] }), modelId: 'm1' })
    expect(isChecked('custom-model-custom-protocol')).toBe(true)
    h.detect = () => answer(probe({ endpoints: [CHAT], models: ['m1'] }))
    let from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([['detect', named]])
    expect(failure()).toBe('This route needs its own upstream address.')
    await type('custom-model-route-address-0', 'https://relay.test/anthropic/')
    from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['detect', named],
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints: [CHAT],
        routes: [{ id: ROUTE, incoming: 'any', outgoing: 'anthropic-messages', modelId: undefined, baseUrl: 'https://relay.test/anthropic' }],
        harnessProtocols: undefined, unverified: false, models: [formEntry('m1')], catalogModels: ['m1'],
      }],
      ['refresh', null],
    ])
    expect(failure()).toBeUndefined()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('a connection’s model settings: an unreadable limit, then a max context over the input limit', async () => {
    await open({ manageCatalog: true, connection: saved({ models: [{ id: 'a' }] }) })
    h.detect = () => answer(probe({ endpoints: [CHAT], models: ['a'] }))
    await advance(400)
    await type('custom-model-maxOutput', 'lots')
    let from = h.calls.length
    await submit()
    expect(since(from)).toEqual([])
    expect(failure()).toBe(LIMIT_INVALID)
    await type('custom-model-maxOutput', '16K')
    await click(limitPreset('contextWindow', '128K'))
    // The presets stop at the input limit; a larger value typed and submitted from the field is refused, naming the limit.
    await type('custom-model-maxContext', '300K')
    from = h.calls.length
    await submit()
    expect(since(from)).toEqual([])
    expect(failure()).toBe(MAX_OVER_INPUT)
  })

  it('a new connection with no model, after checking its address with none named', async () => {
    await open()
    await type('custom-model-address-0', ADDRESS)
    await type('custom-model-key', 'sk-typed')
    await advance(400)
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([['detect', { apiKey: 'sk-typed', baseUrl: ADDRESS, modelId: undefined }]])
    expect(failure()).toBe('Select at least one model')
  })
})

describe('Save sends', () => {
  it.each([
    { reason: 'timeout' as const, endpoints: [RESPONSES, CHAT] },
    { reason: 'refused' as const, endpoints: [RESPONSES] },
  ])('saves the confirmed protocol and handles the old protocol’s $reason', async ({ reason, endpoints }) => {
    const onClose = await open({ connection: saved(), modelId: 'm1' })
    h.detect = () => answer(probe({
      endpoints: [RESPONSES], models: ['m1'], failures: [{ step: 'openai-chat-completions', reason }],
    }))
    await advance(400)
    expect(h.calls).toStrictEqual([['efforts', ['m1']], ['detect', { ...named, listOnly: true }], ['detect', named]])

    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints, routes: [], harnessProtocols: undefined,
        unverified: false, models: [formEntry('m1')], catalogModels: ['m1'],
      }],
      ['refresh', null],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('one model’s form as set, with what the background check found the address takes', async () => {
    const onClose = await open({
      machine: 'device-1', modelId: 'm1', connection: saved({
        harnessProtocols: { codex: 'openai-responses' },
        models: [
          { id: 'm1', image: false, toolCall: false, efforts: ['low', 'high'], defaultEffort: 'low', effortCatalog: { kind: 'not-found' } },
          { id: 'm2', maxOutput: 9, effortCatalog: { kind: 'not-found' } },
        ],
      }),
    })
    h.detect = () => answer(probe({ endpoints: [RESPONSES], models: ['m1', 'm2'] }))
    await advance(400)
    expect(h.calls).toStrictEqual([['efforts', ['m1']], ['detect', { ...named, listOnly: true }], ['detect', named]])
    await type('custom-model-contextWindow', '1M')
    await click(limitPreset('maxOutput', '16K'))
    await click(limitPreset('maxContext', '600K'))
    await click(q('custom-model-fast')!.querySelector<HTMLElement>('[data-slot="checkbox"]')!)
    expect(isChecked('custom-model-fast')).toBe(true)
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints: [RESPONSES], routes: [], harnessProtocols: { codex: 'openai-responses' }, unverified: false,
        catalogModels: ['m1', 'm2'],
        models: [
          {
            id: 'm1', toolCall: false, image: false, thinking: true, thinkingOnly: false, thinkingOptional: true, fast: true, efforts: ['low', 'high'],
            defaultEffort: 'low', contextWindow: 1_000_000, maxOutput: 16_384, contextLengths: [300_000, 600_000], defaultContextLength: 300_000,
          },
          { id: 'm2', maxOutput: 9 },
        ],
      }],
      ['refresh', 'device-1'],
    ])
    expect(onClose).toHaveBeenCalledOnce()
    expect(new Set(h.machines)).toEqual(new Set(['device-1']))
  })

  it.each([
    ['the protocols it took', () => answer(probe({ endpoints: [ANTHROPIC, CHAT] })), [ANTHROPIC, CHAT], false, undefined],
    ['where a relay does not serve the model', () => answer(probe({ failures: [{ step: 'openai-responses', reason: 'model-not-found' }], unserved: [RESPONSES] })), [RESPONSES], true, 'model-not-found'],
    ['where the key was refused', () => answer(probe({ failures: [{ step: 'anthropic-messages', reason: 'unauthorized' }], refused: [ANTHROPIC] })), [ANTHROPIC], true, 'unauthorized'],
    ['OpenAI Chat for an unresolvable host', () => answer(probe({ failures: [{ step: 'models', reason: 'dns' }] })), [CHAT], true, 'dns'],
    ['OpenAI Chat for an address that answered and took none', () => answer(probe({ models: ['m1'], failures: [{ step: 'openai-chat-completions', reason: 'no-model' }] })), [CHAT], true, 'answered'],
    ['OpenAI Chat for a check the host refused', () => refused('busy'), [CHAT], true, 'unchecked'],
    ['OpenAI Chat for a check that failed', () => Promise.reject(new Error('gone')), [CHAT], true, 'unchecked'],
  ])('checks an unchecked address with the named model and keeps %s', async (_case, respond, endpoints, unverified, reason) => {
    const onClose = await open({ connection: saved(), modelId: 'm1' })
    h.detect = respond
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['detect', named],
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints, routes: [], harnessProtocols: undefined, unverified,
        ...(reason ? { unverifiedReason: { reason, modelId: 'm1' } } : {}), models: [formEntry('m1')],
        ...(reason === 'answered' ? { catalogModels: ['m1'] } : {}),
      }],
      ['refresh', null],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('a renamed model in its place, dropping the model it now names and moving its routes to it', async () => {
    const onClose = await open({
      modelId: 'm1', connection: saved({
        models: [{ id: 'm1', maxOutput: 4_096 }, { id: 'm2' }],
        routes: [{ id: ROUTE, incoming: 'anthropic-messages', outgoing: 'openai-chat-completions', modelId: 'm1' }],
      }),
    })
    await type('custom-model-name', 'm2')
    h.detect = () => answer(probe({ endpoints: [CHAT] }))
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['detect', { connectionId: ID, baseUrl: ADDRESS, modelId: 'm2' }],
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints: [CHAT],
        routes: [{ id: ROUTE, incoming: 'anthropic-messages', outgoing: 'openai-chat-completions', modelId: 'm2', baseUrl: undefined }],
        harnessProtocols: undefined, unverified: false, models: [formEntry('m2', { maxOutput: 4_096 })],
      }],
      ['refresh', null],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('a platform connection as it is, with the typed key, asking nothing about its address (Save button)', async () => {
    const onClose = await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    await type('custom-model-key', 'sk-new')
    const from = h.calls.length
    await click(button('custom-model-save'))
    expect(since(from)).toStrictEqual([
      ['save', {
        id: ID, name: 'DeepSeek', preset: 'deepseek', endpoints: DEEPSEEK, routes: [], harnessProtocols: undefined, apiKey: 'sk-new',
        models: [formEntry('deepseek-chat')],
      }],
      ['refresh', null],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('no thinking levels for a model with thinking off', async () => {
    await open({ connection: deepseek({ models: [{ id: 'deepseek-chat', thinking: false, efforts: ['high'], defaultEffort: 'high' }] }), modelId: 'deepseek-chat' })
    expect(q('custom-model-thinking-levels')).toBeNull()
    const from = h.calls.length
    await submit()
    expect(since(from)[0]).toStrictEqual(['save', {
      id: ID, name: 'DeepSeek', preset: 'deepseek', endpoints: DEEPSEEK, routes: [], harnessProtocols: undefined,
      models: [formEntry('deepseek-chat', { thinking: false, efforts: undefined })],
    }])
  })

  it('the window Codex’s config gave as the max context, with its tiers', async () => {
    await open({
      modelId: 'deepseek-chat',
      connection: deepseek({ discovered: { source: 'codex-provider', keyLast4: 'abcd' }, models: [{ id: 'deepseek-chat', contextWindow: 400_000 }] }),
    })
    expect(field('custom-model-maxContext').value).toBe('400K')
    expect([...field('custom-model-maxContext').closest('label')!.querySelectorAll('.gg-model-hint')].map(hint => hint.textContent)).toContain('From your Codex config')
    const from = h.calls.length
    await submit()
    expect(since(from)[0]).toStrictEqual(['save', {
      id: ID, name: 'DeepSeek', preset: 'deepseek', endpoints: DEEPSEEK, routes: [], harnessProtocols: undefined,
      models: [formEntry('deepseek-chat', { contextWindow: 400_000, contextLengths: [300_000, 400_000], defaultContextLength: 300_000 })],
    }])
  })

  it('a connection’s models as set: the ones on with their changed settings, the rest kept off, and its address', async () => {
    const onClose = await open({
      machine: 'device-1', manageCatalog: true,
      connection: saved({ models: [{ id: 'a', maxOutput: 8_192 }, { id: 'b' }], disabledModels: [{ id: 'c', image: false }] }),
    })
    h.detect = () => answer(probe({ endpoints: [CHAT], models: ['a', 'b', 'c'] }))
    await advance(400)
    expect(h.calls).toStrictEqual([['efforts', ['a']], ['detect', { connectionId: ID, baseUrl: ADDRESS, modelId: 'a', listOnly: true }], ['detect', { connectionId: ID, baseUrl: ADDRESS, modelId: 'a' }]])
    await click(limitPreset('contextWindow', '128K'))
    await click(limitPreset('maxOutput', '16K'))
    expect(button('custom-model-save').disabled).toBe(false)
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['save', {
        id: ID, name: 'Relay', preset: null, endpoints: [CHAT], apiUrl: ADDRESS, routes: [], harnessProtocols: undefined, unverified: false,
        catalogModels: ['a', 'b', 'c'],
        models: [{ id: 'a', maxOutput: 16_384, contextWindow: 131_072, fast: undefined }, { id: 'b', contextWindow: 131_072, maxOutput: 16_384, fast: undefined }],
        disabledModels: [{ id: 'c', image: false }],
      }],
      ['refresh', 'device-1'],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  /** A connection with two models on, set apart in their thinking levels, and one off. */
  const twoModels = async () => {
    const onClose = await open({
      machine: 'device-1', manageCatalog: true,
      connection: saved({ models: [{ id: 'a', efforts: ['high', 'max'], defaultEffort: 'max' }, { id: 'b', efforts: ['max'] }], disabledModels: [{ id: 'c' }] }),
    })
    h.detect = () => answer(probe({ endpoints: [CHAT], models: ['a', 'b', 'c'] }))
    await advance(400)
    return onClose
  }
  const option = (name: string) => [...q('custom-model-advanced')!.querySelectorAll('label')].find(label => label.textContent === name)!
  const state = (name: string) => {
    const box = option(name).querySelector('[data-slot="checkbox"]')!
    return box.hasAttribute('data-indeterminate') ? 'mixed' : box.hasAttribute('data-checked')
  }
  const toggle = (name: string) => click(option(name).querySelector<HTMLElement>('[data-slot="checkbox"]')!)
  const applyTo = async (name: string) => {
    await click(button('custom-model-scope'))
    await advance(0)
    expect([...document.querySelectorAll('[role="option"]')].map(item => item.textContent)).toEqual(['All models', 'a', 'b'])
    await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === name)!)
    await advance(0)
    expect(button('custom-model-scope').textContent).toBe(name)
  }
  const savedModels = async () => {
    const from = h.calls.length
    await submit()
    const [save] = since(from) as [[string, { models: unknown; disabledModels: unknown }]]
    expect(save[0]).toBe('save')
    return { models: save[1].models, disabledModels: save[1].disabledModels }
  }

  it('all models: a change writes that one setting to each model on, and nothing else of theirs', async () => {
    await twoModels()
    expect(button('custom-model-scope').textContent).toBe('All models')
    expect([state('High'), state('Max')]).toEqual(['mixed', true])
    await toggle('Tool calling')
    expect(await savedModels()).toStrictEqual({
      models: [
        { id: 'a', efforts: ['high', 'max'], defaultEffort: 'max', toolCall: false, contextWindow: undefined, fast: undefined },
        { id: 'b', efforts: ['max'], toolCall: false, contextWindow: undefined, fast: undefined },
      ],
      disabledModels: [{ id: 'c' }],
    })
  })

  it('one model: it shows its own settings, changes to two models are kept across switching, and none is turned on or off', async () => {
    const onClose = await twoModels()
    await applyTo('b')
    expect([state('High'), state('Max')]).toEqual([false, true])
    await toggle('High')
    await applyTo('a')
    expect([state('High'), state('Low')]).toEqual([true, false])
    await toggle('Low')
    await applyTo('b')
    expect(state('High')).toBe(true)
    expect(await savedModels()).toStrictEqual({
      models: [
        { id: 'a', efforts: ['low', 'high', 'max'], defaultEffort: 'max', contextWindow: undefined, fast: undefined },
        { id: 'b', efforts: ['high', 'max'], defaultEffort: undefined, contextWindow: undefined, fast: undefined },
      ],
      disabledModels: [{ id: 'c' }],
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('one model: Cancel drops every change made to any model', async () => {
    const onClose = await twoModels()
    await applyTo('b')
    await toggle('High')
    const from = h.calls.length
    await click([...document.querySelectorAll<HTMLButtonElement>('.gg-model-dialog-footer button')].find(element => element.textContent === 'Cancel')!)
    expect(onClose).toHaveBeenCalledOnce()
    expect(since(from)).toStrictEqual([])
  })

  it('a new connection unverified, named by its host, when its check is slower than six seconds', async () => {
    const onClose = await open()
    await type('custom-model-address-0', 'https://relay.test/v1/')
    await type('custom-model-key', 'sk-typed')
    await advance(400)
    expect(h.calls).toStrictEqual([['detect', { apiKey: 'sk-typed', baseUrl: ADDRESS, listOnly: true }], ['detect', { apiKey: 'sk-typed', baseUrl: ADDRESS }]])
    await addByName('my-model')
    h.detect = never
    const from = h.calls.length
    await submit()
    const check = ['detect', { apiKey: 'sk-typed', baseUrl: ADDRESS, modelId: 'my-model' }]
    expect(since(from)).toStrictEqual([check])
    expect(button('custom-model-save').textContent).toBe('Saving…')
    await advance(5_999)
    expect(since(from)).toStrictEqual([check])
    await advance(1)
    expect(since(from)).toStrictEqual([
      check,
      ['save', {
        name: 'relay.test', preset: null, endpoints: [CHAT], apiUrl: 'https://relay.test/v1/', routes: [], harnessProtocols: undefined,
        unverified: true, unverifiedReason: { reason: 'unchecked', modelId: 'my-model' }, apiKey: 'sk-typed', models: [{ id: 'my-model' }], disabledModels: [],
      }],
      ['refresh', null],
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['is slower than six seconds', never],
    ['answered every protocol with an error', () => answer(probe({ failures: [{ step: 'models', reason: 'no-list' }, { step: 'anthropic-messages', reason: 'refused' }] }))],
    ['refused the key on every path', () => answer(probe({ failures: [{ step: 'models', reason: 'unauthorized' }], refused: [{ protocol: 'openai-chat-completions', baseUrl: 'https://ark.cn-beijing.volces.com/api/coding' }] }))],
  ] as const)('an official Anthropic address as Anthropic when its check %s', async (_case, detect) => {
    await open()
    await type('custom-model-address-0', 'https://ark.cn-beijing.volces.com/api/coding')
    await type('custom-model-key', 'sk-typed')
    await advance(400)
    await addByName('ark-code-latest')
    h.detect = detect
    await submit()
    await advance(6_000)
    expect(h.calls.find(([action]) => action === 'save')?.[1]).toMatchObject({
      endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://ark.cn-beijing.volces.com/api/coding' }], unverified: true,
    })
  })

  it('a new platform connection with the preset’s name and endpoints', async () => {
    await open({ group: 'api' })
    await type('custom-model-key', 'sk-new')
    await advance(400)
    expect(h.calls).toStrictEqual([['test', { apiKey: 'sk-new', endpoints: zhipu.endpoints }]])
    await addByName('glm-5')
    const from = h.calls.length
    await submit()
    expect(since(from)).toStrictEqual([
      ['save', {
        name: zhipu.name, preset: 'zhipu', endpoints: zhipu.endpoints, routes: [], harnessProtocols: undefined, apiKey: 'sk-new',
        models: [{ id: 'glm-5' }], disabledModels: [],
      }],
      ['refresh', null],
    ])
  })
})

describe('Persistent', () => {
  const codex = [{ id: 'codex', capabilities: { effort: { kind: 'selectable', declaredOnlyOptions: { persistent: { name: 'Persistent' } } }, modelProtocols: ['openai-responses'] } }]
  const box = () => q('custom-model-effort-persistent')?.querySelector<HTMLElement>('[data-slot="checkbox"]')
  const savedModel = () => (h.calls.filter(([kind]) => kind === 'save').at(-1)![1] as { models: { persistent?: boolean }[] }).models[0]!

  it('is checked beside the levels and saved as its own field', async () => {
    h.agents = codex
    await open({ connection: saved({ endpoints: [RESPONSES], models: [{ id: 'm1', efforts: ['high'] }] }), modelId: 'm1' })
    h.detect = () => answer(probe({ endpoints: [RESPONSES], models: ['m1'] }))
    await advance(400)
    await click(box()!)
    await submit()
    expect(savedModel()).toMatchObject({ efforts: ['high'], persistent: true })
  })

  it('is not shown where no engine of that computer declares it, and what is stored stays', async () => {
    await open({ connection: saved({ endpoints: [RESPONSES], models: [{ id: 'm1', persistent: true }] }), modelId: 'm1' })
    h.detect = () => answer(probe({ endpoints: [RESPONSES], models: ['m1'] }))
    await advance(400)
    expect(box()).toBeUndefined()
    await submit()
    expect(savedModel().persistent).toBe(true)
  })

  it('is off for an address its engine only reaches through the converter', async () => {
    h.agents = codex
    await open({ connection: deepseek({ models: [{ id: 'deepseek-chat', persistent: true }] }), modelId: 'deepseek-chat' })
    await advance(400)
    expect([box()!.hasAttribute('data-checked'), box()!.hasAttribute('data-disabled')]).toEqual([false, true])
    await submit()
    expect(savedModel()).not.toHaveProperty('persistent')
  })
})

describe('after Save', () => {
  it.each([
    ['Add a new connection to change this API address', 'Agents still use this address; add a new configuration instead.'],
    ["Error invoking remote method 'agent-config': Error: The custom model no longer exists", 'This configuration was removed; add it again.'],
    ['An API key is required on this device', 'Enter the API key first.'],
    ['API key is unavailable on this device', 'Enter the API key first.'],
    ['disk full', 'Not saved; try again.'],
  ])('says the refusal %j as what to do next and stays open', async (message, said) => {
    const onClose = await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    h.save = () => refused(message)
    const from = h.calls.length
    await submit()
    expect(since(from).map(([name]) => name)).toEqual(['save'])
    expect(failure()).toBe(said)
    expect(onClose).not.toHaveBeenCalled()
    expect(button('custom-model-save').textContent).toBe('Save')
    expect(button('custom-model-save').disabled).toBe(false)
  })

  it('says the settings process did not answer when it hands over no client in twenty seconds', async () => {
    const onClose = await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    h.clientAnswer = never()
    const from = h.calls.length
    await submit()
    expect(button('custom-model-save').textContent).toBe('Saving…')
    expect(button('custom-model-save').disabled).toBe(true)
    expect(button('custom-model-test').disabled).toBe(true)
    expect([...document.querySelectorAll<HTMLButtonElement>('.gg-model-dialog-footer button')].find(element => element.textContent === 'Cancel')!.disabled).toBe(true)
    await advance(19_999)
    expect(failure()).toBeUndefined()
    await advance(1)
    expect(failure()).toBe(NO_ANSWER)
    expect(since(from)).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('says a save unanswered in twenty seconds was not answered, and rereads the list if it lands later', async () => {
    const onClose = await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    const late = deferred<unknown>()
    h.save = () => late.promise
    const from = h.calls.length
    await submit()
    await advance(19_999)
    expect(failure()).toBeUndefined()
    await advance(1)
    expect(failure()).toBe(NO_ANSWER)
    expect(since(from).map(([name]) => name)).toEqual(['save'])
    late.resolve({ success: true, data: {} })
    await flush()
    expect(since(from).slice(1)).toStrictEqual([['refresh', null]])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes once the list is reread, or after twenty seconds when the reread does not answer', async () => {
    const onClose = await open({ connection: deepseek(), modelId: 'deepseek-chat' })
    await advance(400)
    h.refresh = never
    await submit()
    expect(onClose).not.toHaveBeenCalled()
    expect(button('custom-model-save').textContent).toBe('Saving…')
    await advance(19_999)
    expect(onClose).not.toHaveBeenCalled()
    await advance(1)
    expect(onClose).toHaveBeenCalledOnce()
    expect(failure()).toBeUndefined()
  })
})

describe('model import confirmation', () => {
  it('opens a local candidate with its masked key and configured models, without requests or a save', async () => {
    await open({ manageCatalog: true, connection: saved({ pendingImport: true, keySaved: false, confirmedAt: undefined,
      discovered: { source: 'codex-provider', keyLast4: 'abcd' } }) })
    await advance(1_000)
    expect(title()).toBe('Import model configuration')
    expect(field('custom-model-connection-name').value).toBe('Relay')
    expect(document.querySelector('input[aria-label="Model name"]')).not.toBeNull()
    expect(field('custom-model-key').placeholder).toBe('••••••••abcd')
    expect(field('custom-model-key').required).toBe(false)
    expect(field('custom-model-address-0').value).toBe('https://relay.test')
    expect(h.calls.filter(([kind]) => ['detect', 'test', 'save'].includes(kind as string))).toEqual([])
    expect(button('custom-model-save').disabled).toBe(false)
    await submit()
    expect(h.calls.some(([kind]) => kind === 'detect' || kind === 'test')).toBe(false)
    expect(h.calls.filter(([kind]) => kind === 'save')).toEqual([['save', {
      id: ID, name: 'Relay', preset: null, apiUrl: ADDRESS, endpoints: [CHAT], routes: [], harnessProtocols: undefined,
      models: [{ id: 'm1' }], disabledModels: [],
    }]])
  })

  it.each([ADDRESS, 'https://relay.test/v2', 'https://relay.test/openai/v1', 'https://relay.test/anthropic'])(
    'reviewing %s keeps its raw address, routes and model settings without re-entering a key', async apiUrl => {
      const endpoints = [{ ...CHAT, baseUrl: apiUrl }]
      const routes = [{ id: ROUTE, incoming: 'any' as const, outgoing: 'openai-chat-completions' as const }]
      const models = [{ id: 'm1', thinking: false, image: false }]
      await open({ manageCatalog: true, connection: saved({ apiUrl, endpoints, routes, models, confirmedAt: undefined }) })
      expect(field('custom-model-address-0').value).toBe(apiUrl === ADDRESS ? 'https://relay.test' : apiUrl)
      expect(button('custom-model-save').disabled).toBe(false)
      await submit()
      const request = h.calls.find(([kind]) => kind === 'save')![1] as Record<string, unknown>
      expect(request).toMatchObject({ id: ID, apiUrl, endpoints, models })
      expect(request.routes).toEqual([{ ...routes[0], baseUrl: undefined, modelId: undefined }])
      expect(request).not.toHaveProperty('apiKey')
      expect(h.calls.some(([kind]) => kind === 'detect' || kind === 'test')).toBe(false)
    })
})

it('walks the same confirmation form sequentially, with skip and close leaving the rest unsaved', async () => {
  const first = saved({ pendingImport: true, keySaved: false, confirmedAt: undefined, name: 'First' });
  const second = { ...first, id: '581825a8-60b9-4c83-8d1b-f104e3db0269', name: 'Second' };
  const onClose = vi.fn();
  await harness.render(createNode(ModelImportDialog, { connections: [first, second], onClose }));
  expect(document.body.textContent).toContain('1 of 2');
  expect(field('custom-model-connection-name').value).toBe('First');
  await click([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Skip')!);
  expect(document.body.textContent).toContain('2 of 2');
  expect(field('custom-model-connection-name').value).toBe('Second');
  await click(document.querySelector<HTMLElement>('[data-slot="dialog-close"]')!);
  expect(onClose).toHaveBeenCalledOnce();
  expect(h.calls.some(([kind]) => kind === 'save')).toBe(false);
});

it('asks for a missing source key and never offers to test it until the person types one', async () => {
  await open({ manageCatalog: true, connection: saved({ pendingImport: true, keySaved: false, confirmedAt: undefined,
    discovered: { source: 'codex-provider', keyLast4: '', keyAvailable: false } }) });
  expect(field('custom-model-key').required).toBe(true);
  expect(field('custom-model-key').placeholder).toBe('Enter your API key');
  expect(button('custom-model-test').disabled).toBe(true);
  expect(button('custom-model-save').disabled).toBe(true);
  expect(document.body.textContent).toContain('configuration references an environment variable');
  await type('custom-model-key', 'sk-typed');
  expect(button('custom-model-test').disabled).toBe(false);
  expect(h.calls.some(([kind]) => kind === 'detect' || kind === 'test')).toBe(false);
  await submit();
  expect(h.calls.find(([kind]) => kind === 'save')![1]).toMatchObject({ id: ID, apiKey: 'sk-typed' });
});

it('manually adds an Anthropic-only address without Test and saves the detected Anthropic endpoint', async () => {
  await open()
  await type('custom-model-address-0', 'https://anthropic-only.test')
  await type('custom-model-key', 'sk-typed')
  await advance(400)
  await addByName('claude-relay')
  const from = h.calls.length
  const endpoint = { protocol: 'anthropic-messages', baseUrl: 'https://anthropic-only.test' } as const
  h.detect = () => answer(probe({ endpoints: [endpoint], models: ['claude-relay'] }))
  await submit()
  expect(since(from).filter(([kind]) => kind === 'detect')).toEqual([['detect', { apiKey: 'sk-typed', baseUrl: 'https://anthropic-only.test', modelId: 'claude-relay' }]])
  expect(h.calls.find(([kind]) => kind === 'save')![1]).toMatchObject({ endpoints: [endpoint], unverified: false })
})

it('keeps a candidate’s Anthropic endpoints when the missing key is filled without Test', async () => {
  await open({ manageCatalog: true, connection: saved({ pendingImport: true, keySaved: false, confirmedAt: undefined,
    endpoints: [ANTHROPIC], discovered: { source: 'claude-settings', keyLast4: '', keyAvailable: false } }) })
  await type('custom-model-key', 'sk-typed')
  await advance(1_000)
  await submit()
  expect(h.calls.some(([kind]) => kind === 'detect' || kind === 'test')).toBe(false)
  expect(h.calls.find(([kind]) => kind === 'save')![1]).toMatchObject({ endpoints: [ANTHROPIC] })
})
