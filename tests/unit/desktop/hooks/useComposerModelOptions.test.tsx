// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Reading } from '@/lib/replica'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import type { useAgents } from '@renderer/lib/stores/use-agents'
import type { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status'
import { useComposerModelOptions } from '@renderer/features/sessions/session-config/use-composer-model-options'
import { readValue } from '../../../support/appSettingsDouble'

type Inputs = Parameters<typeof useComposerModelOptions>
type ModelState = ReturnType<typeof useComposerModelOptions>

const io = vi.hoisted(() => ({
  agents: vi.fn<typeof useAgents>(),
  auth: vi.fn<typeof useAgentAuthStatus>(),
  models: Symbol('custom model list'),
  plan: Symbol('subscription plan'),
  readModels: vi.fn<() => Reading<CustomModelConnection[]>>(),
  readPlan: vi.fn<() => Reading<unknown>>(),
  read: vi.fn<(replica: symbol, args: (string | null)[] | null) => Reading<unknown>>(),
  host: vi.fn<() => { remote: { deviceId: string } | null }>(),
}))

vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgents: io.agents }))
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({ useAgentAuthStatus: io.auth }))
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: io.host }))
vi.mock('@/lib/replica', () => ({ useReplica: io.read }))
vi.mock('@renderer/features/sessions/session-config/custom-models', () => ({ customModels: io.models }))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ subscriptionPlan: io.plan }))
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}))
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: vi.fn() }))
vi.mock('@/lib/appLinks', () => ({ billingLinksAvailable: () => false, openBillingPage: vi.fn() }))
vi.mock('@/platform', () => ({ platform: { capabilities: { modelSettings: true } } }))

const harnessOptions = { own: { name: 'Own model' } } satisfies NonNullable<Inputs[0]>
let state: ModelState
let root: Root

function Harness({ input }: { input: Inputs }) {
  state = useComposerModelOptions(...input)
  return null
}

async function render(input: Inputs) {
  await act(async () => { root.render(<Harness input={input} />) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.host.mockReturnValue({ remote: null })
  io.agents.mockReturnValue(readValue([]))
  io.auth.mockReturnValue({ auth: null, refresh: async () => {} })
  io.readModels.mockReturnValue(readValue([]))
  io.readPlan.mockReturnValue({ state: 'unknown' })
  io.read.mockImplementation((replica) => {
    if (replica === io.models) return io.readModels()
    if (replica === io.plan) return io.readPlan()
    throw new Error('unexpected model replica')
  })
  root = createRoot(document.createElement('div'))
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.unstubAllGlobals()
  state = undefined
})

describe('useComposerModelOptions', () => {
  it('leaves the picker unknown while agent names are still reading', async () => {
    io.agents.mockReturnValue({ state: 'unknown' })
    await render([harnessOptions, [], 'codex'])
    expect(state).toBeUndefined()
  })

  it('keeps base options while marking the custom model read as loading or failed', async () => {
    io.readModels.mockReturnValue({ state: 'unknown' })
    await render([harnessOptions, [], 'codex'])
    expect(state).toMatchObject({
      own: { name: 'Own model' },
      'custom-models-status': { name: 'customModels.loading', disabled: true },
    })

    io.readModels.mockReturnValue({
      ...readValue([]), stale: true, error: new Error('cannot refresh models'),
    })
    await render([harnessOptions, [], 'codex'])
    expect(state).toMatchObject({
      own: { name: 'Own model' },
      'custom-models-status': {
        name: 'customModels.listFailed', disabled: true, disabledReason: 'customModels.retryInSettings',
      },
    })
  })

  it('keeps an empty ready list null and does not add a read status without a provider', async () => {
    await render([null, [], 'codex'])
    expect(state).toBeNull()
    io.readModels.mockReturnValue({ state: 'unknown' })
    await render([harnessOptions, [], null])
    expect(state).toMatchObject({ own: { name: 'Own model' } })
    expect(state).not.toHaveProperty('custom-models-status')
  })

  it('reads the remote signed-in provider plan without probing and puts the plan on its model', async () => {
    io.host.mockReturnValue({ remote: { deviceId: 'machine-1' } })
    io.auth.mockReturnValue({
      auth: { status: { kind: 'authenticated', credentialKind: 'subscription' }, login: null },
      refresh: async () => {},
    })
    io.readPlan.mockReturnValue(readValue({ payer: 'subscription', plan: 'ChatGPT Plus' }))
    await render([harnessOptions, [], 'codex'])
    expect(io.auth).toHaveBeenCalledWith('codex', undefined, { machine: 'machine-1', probe: false })
    expect(io.read).toHaveBeenCalledWith(io.models, ['machine-1'])
    expect(io.read).toHaveBeenCalledWith(io.plan, ['machine-1', 'codex'])
    expect(state).toMatchObject({ own: { tag: 'ChatGPT Plus' } })
  })
})
