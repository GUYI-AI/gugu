// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CustomModelsGroup } from '@/components/settings/CustomModelsGroup'
import { followRendererSession, queryClient, UNKNOWN } from '@/lib/replica'
import type { CustomModelConnection } from '@gugu/session-core/models/custom-model'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { clickElement, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

const runtime = vi.hoisted(() => ({
  supported: true,
  rows: [] as CustomModelConnection[],
  test: vi.fn(),
  remove: vi.fn(),
  selectMachine: vi.fn(),
  /** The full list, which waits for every CLI to be looked for. */
  agents: vi.fn(),
  /** The same agents by name only. */
  offered: vi.fn(),
  connections: vi.fn(),
  signIn: vi.fn(),
}))

vi.mock('@/platform', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/platform')>()
  return { ...original, platform: { ...original.platform, capabilities: {
    ...original.platform.capabilities, get modelSettings() { return runtime.supported },
  } } }
})
vi.mock('@renderer/features/remote-hosts/device-scope-picker', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/features/remote-hosts/device-scope-picker')>(),
  useSelectedRemoteDevice: () => runtime.selectMachine(),
}))
vi.mock('@renderer/lib/stores/use-agents', async (importOriginal) => ({
  ...await importOriginal<typeof import('@renderer/lib/stores/use-agents')>(),
  useAgents: () => runtime.agents(),
  useOfferedAgents: () => runtime.offered(),
}))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async (machine: string | null) => ({
    listConnections: async (input: { providerId: string }) => ({ success: true, data: await runtime.connections(input.providerId) }),
    refreshAuthStatus: (input: { providerId: string; connectionId: string }) => runtime.signIn(input),
    readSubscription: async () => ({ success: true, data: { payer: 'unknown' } }),
    readSubscriptionUsage: async () => ({ success: true, data: { kind: 'unavailable', reason: 'not-reported' } }),
    listCustomModels: async () => ({ success: true, data: [...runtime.rows] }),
    testCustomModel: (input: unknown) => runtime.test(machine, input),
    removeCustomModel: (input: unknown) => runtime.remove(machine, input),
  }),
}))

// The ••• menu's items as plain buttons: these tests are about what an action does, not how the menu opens.
vi.mock('@/components/settings/RowMoreMenu', () => ({
  RowMoreMenu: ({ actions }: { actions: Array<{ label: string; onSelect: () => void; disabled?: boolean }> }) => <>{actions.map((action) =>
    <button key={action.label} aria-label={action.label} disabled={action.disabled} onClick={action.onSelect}>{action.label}</button>)}</>,
}))

const connection: CustomModelConnection = {
  id: '481825a8-60b9-4c83-8d1b-f104e3db0269', name: 'Fixture models', preset: null,
  credentialRef: 'ref', keySaved: true, models: [],
  endpoints: [{ protocol: 'openai-responses', baseUrl: 'https://provider.example/v1' }],
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  runtime.supported = true
  runtime.agents.mockReturnValue({ state: 'value', value: [] })
  runtime.offered.mockReturnValue(UNKNOWN)
  runtime.rows = [connection]
  runtime.test.mockReset()
  runtime.remove.mockReset()
  runtime.connections.mockReset().mockResolvedValue([])
  runtime.signIn.mockReset()
  runtime.selectMachine.mockReturnValue({ deviceId: 'remote-fixture', device: { label: 'Workstation', isOnline: true } })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  harness = createReactHarness()
})
afterEach(() => {
  harness.cleanup()
  vi.unstubAllGlobals()
})

async function render() {
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <CustomModelsGroup providedModels={<span>Built-in models</span>} />
  </SessionLocalizationProvider></QueryClientProvider>)
}

it('keeps built-in models visible when this platform cannot edit custom models', async () => {
  runtime.supported = false
  await render()
  expect(harness.container.textContent).toContain('Built-in models')
  expect(harness.container.querySelector('[data-testid="settings-models-desktop-only"]')).not.toBeNull()
  expect(harness.container.querySelector('[data-testid="custom-model-add"]')).toBeNull()
})

it('reports a test failure on the custom model group, leaves its row intact, and re-enables the control', async () => {
  runtime.test.mockResolvedValue({ success: false, error: { message: 'Fixture endpoint timed out' } })
  await render()
  const rowSelector = `[data-custom-connection="${connection.id}"]`
  await waitForCondition(() => !!harness.container.querySelector(rowSelector), 'the connection appears')
  const row = harness.container.querySelector(rowSelector)!
  const test = [...row.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label') === translateSessionMessage('customModels.test'))!
  await clickElement(test)
  expect(runtime.test).toHaveBeenCalledExactlyOnceWith('remote-fixture', { connectionId: connection.id, modelId: undefined })
  const modelGroup = harness.container.querySelector('[data-testid="settings-custom-models"]')!
  expect(modelGroup.querySelector('[role="status"]')?.textContent).toContain('Fixture endpoint timed out')
  expect(test.disabled).toBe(false)
  expect(modelGroup.querySelector(rowSelector)).not.toBeNull()
})

it('removes the connection on the selected device and refreshes the list', async () => {
  runtime.remove.mockImplementationOnce(async () => {
    runtime.rows = []
    return { success: true }
  })
  await render()
  const rowSelector = `[data-custom-connection="${connection.id}"]`
  await waitForCondition(() => !!harness.container.querySelector(rowSelector), 'the connection appears')
  const row = harness.container.querySelector(rowSelector)!
  const remove = [...row.querySelectorAll('button')]
    .find((button) => button.getAttribute('aria-label') === translateSessionMessage('customModels.remove'))!
  await clickElement(remove)
  expect(runtime.remove).toHaveBeenCalledExactlyOnceWith('remote-fixture', { connectionId: connection.id })
  await waitForCondition(() => !harness.container.querySelector(rowSelector), 'the refreshed list omits the removed connection')
})

it('says a listed model the address refuses is not offered, not that the connection works', async () => {
  runtime.rows = [{ ...connection, models: [{ id: 'retired' }] }]
  runtime.test.mockResolvedValue({ success: true, data: { kind: 'model-refused', reason: 'model-not-found', models: ['retired', 'in-plan'] } })
  await render()
  const rowSelector = `[data-custom-connection="${connection.id}"]`
  await waitForCondition(() => !!harness.container.querySelector(rowSelector), 'the connection appears')
  await clickElement([...harness.container.querySelectorAll<HTMLButtonElement>(`${rowSelector} button`)]
    .find((button) => button.getAttribute('aria-label') === translateSessionMessage('customModels.test'))!)
  expect(harness.container.querySelector('[data-testid="settings-custom-models"] [role="status"]')?.textContent)
    .toBe(translateSessionMessage('customModels.modelNotServed', { model: 'retired' }))
})

const claude = { id: 'claude', name: 'Claude Code', capabilities: { auth: { kind: 'supported', methods: [], connections: { kind: 'managed' } }, vendorAccount: { kind: 'none' }, subscription: true } }
const saved = (id: string, current = false) => ({ id, kind: 'account', name: id, current })
const plans = () => harness.container.querySelector('[data-testid="settings-coding-plans"]')!
const row = (id: string) => harness.container.querySelector(`[data-subscription-model="claude:${id}"]`)
const words = (key: Parameters<typeof translateSessionMessage>[0]) => translateSessionMessage(key)
const answers = () => {
  const waiting = new Map<string, (kind: string) => void>()
  runtime.signIn.mockImplementation(({ connectionId }: { connectionId: string }) => new Promise(resolve => {
    waiting.set(connectionId, kind => resolve({ success: true, data: { kind } }))
  }))
  return waiting
}
function savedClaudeAccounts(person = 'ann') {
  followRendererSession('SIGNED_OUT', null)
  followRendererSession('SIGNED_IN', person)
  runtime.selectMachine.mockReturnValue(null)
  runtime.agents.mockReturnValue(UNKNOWN)
  runtime.offered.mockReturnValue({ state: 'value', value: [claude] })
  runtime.connections.mockResolvedValue([saved('work', true), saved('spare')])
}

it('lists the saved accounts before the CLIs have been looked for, each saying its sign-in is being read', async () => {
  savedClaudeAccounts()
  const waiting = answers()
  await render()
  await waitForCondition(() => !!row('spare') && waiting.size === 3, 'the saved accounts are listed')
  expect(plans().querySelector('[data-testid="coding-plan-reading"]')?.textContent).toBe(words('customModels.plansReading'))
  expect(row('work')!.textContent).toContain(words('subscriptions.connections.current'))
  for (const id of ['work', 'spare']) expect(row(id)!.textContent).toContain(words('customModels.signInReading'))
  expect(row('spare')!.querySelector('[data-testid="model-switch-spare"]')).toBeNull()

  waiting.get('spare')!('authenticated')
  await waitForCondition(() => !!row('spare')!.querySelector('[data-testid="model-switch-spare"]'), 'the account can be used once its sign-in is read')
  expect(row('work')!.textContent).toContain(words('customModels.signInReading'))
  waiting.get('work')!('authenticated')
  waiting.get('native')!('unauthenticated')
  await waitForCondition(() => !plans().textContent!.includes(words('customModels.signInReading')), 'every sign-in is read')
  expect(row('work')!.textContent).toContain(words('subscriptions.connections.current'))
})

it('ends the reading with a definite word when the sign-in gives no answer or cannot be read', async () => {
  savedClaudeAccounts()
  runtime.signIn.mockImplementation(async ({ connectionId }: { connectionId: string }) => connectionId === 'work'
    ? { success: true, data: { kind: 'unknown' } } : { success: false, error: { message: 'timed out' } })
  await render()
  await waitForCondition(() => !!row('work')?.textContent!.includes(words('customModels.signInUnread'))
    && !!row('spare')?.textContent!.includes(words('customModels.statusReadFailed')), 'both rows say how the reading ended')
  expect(row('work')!.textContent).toContain(words('subscriptions.connections.current'))
})

it('says the CLI is not installed, and does not offer an account the host would refuse', async () => {
  savedClaudeAccounts()
  runtime.agents.mockReturnValue({ state: 'value', value: [{ ...claude, status: 'missing' }] })
  runtime.signIn.mockResolvedValue({ success: true, data: { kind: 'unknown' } })
  await render()
  await waitForCondition(() => !!row('spare')?.textContent!.includes(translateSessionMessage('harnessCatalog.notInstalled', { name: 'Claude Code' })), 'the row says what is missing')
  expect(row('spare')!.querySelector('[data-testid="model-switch-spare"]')).toBeNull()
})

it('says the same for an account that never signed in, and offers no sign-in without the CLI', async () => {
  savedClaudeAccounts()
  runtime.agents.mockReturnValue({ state: 'value', value: [{ ...claude, status: 'missing' }] })
  runtime.signIn.mockResolvedValue({ success: true, data: { kind: 'unauthenticated' } })
  await render()
  await waitForCondition(() => !!row('spare')?.textContent!.includes(translateSessionMessage('harnessCatalog.notInstalled', { name: 'Claude Code' })), 'the row says what is missing')
  expect(row('spare')!.textContent).not.toContain(words('subscriptions.connections.signedOut'))
  expect(row('spare')!.querySelector('[data-testid="model-sign-in-spare"]')).toBeNull()
})

it('says it is reading again, not how the last reading ended, when the page is opened once more', async () => {
  savedClaudeAccounts()
  runtime.signIn.mockResolvedValue({ success: true, data: { kind: 'unknown' } })
  await render()
  await waitForCondition(() => !!row('spare')?.textContent!.includes(words('customModels.signInUnread')), 'the first reading gave no answer')
  const answer = Promise.withResolvers<unknown>()
  runtime.signIn.mockReturnValue(answer.promise)
  // Not awaited: it ends with the reading, which is still to be answered.
  void queryClient.invalidateQueries()
  await waitForCondition(() => !!row('spare')!.textContent!.includes(words('customModels.signInReading')), 'the second reading is shown as one')
  expect(row('spare')!.textContent).not.toContain(words('customModels.signInUnread'))
  answer.resolve({ success: true, data: { kind: 'authenticated' } })
  await waitForCondition(() => !!row('spare')!.querySelector('[data-testid="model-switch-spare"]'), 'the account can be used')
})

it('keeps saying it is reading until both the accounts and the CLIs have been read', async () => {
  savedClaudeAccounts()
  runtime.signIn.mockResolvedValue({ success: true, data: { kind: 'unauthenticated' } })
  await render()
  await waitForCondition(() => !!row('spare')?.textContent!.includes(words('subscriptions.connections.signedOut')), 'the accounts are read')
  expect(plans().querySelector('[data-testid="coding-plan-reading"]')).not.toBeNull()
  runtime.agents.mockReturnValue({ state: 'value', value: [claude] })
  await render()
  await waitForCondition(() => !plans().querySelector('[data-testid="coding-plan-reading"]'), 'the group is no longer reading')
  expect(row('spare')).not.toBeNull()
})

it('says the look for CLIs failed, with a retry, below accounts that are already listed', async () => {
  savedClaudeAccounts()
  runtime.signIn.mockResolvedValue({ success: true, data: { kind: 'unauthenticated' } })
  const retry = vi.fn()
  runtime.agents.mockReturnValue({ state: 'error', error: new Error('fixture list failed'), retry })
  await render()
  await waitForCondition(() => !!row('spare') && plans().textContent!.includes('fixture list failed'), 'the accounts and the failure are both shown')
  expect(plans().querySelector('[data-testid="coding-plan-reading"]')).toBeNull()
  await clickElement([...plans().querySelectorAll('button')].find(button => button.textContent === words('common.retry'))!)
  expect(retry).toHaveBeenCalledOnce()
})

it('says the plans could not be read when the list of agents fails', async () => {
  runtime.agents.mockReturnValue({ state: 'error', error: new Error('fixture list failed'), retry: vi.fn() })
  await render()
  expect(harness.container.querySelector('[data-testid="coding-plan-reading"]')).toBeNull()
  expect(plans().textContent).toContain('fixture list failed')
})

it('reads on when the page is closed and opened again before the answer came', async () => {
  savedClaudeAccounts()
  const waiting = answers()
  await render()
  await waitForCondition(() => waiting.size === 3, 'every sign-in is asked')
  harness.cleanup()
  harness = createReactHarness()
  await render()
  await waitForCondition(() => !!row('spare')?.textContent!.includes(words('customModels.signInReading')), 'the reopened page is still reading')
  waiting.get('spare')!('unauthenticated')
  await waitForCondition(() => row('spare')!.textContent!.includes(words('subscriptions.connections.signedOut')), 'the answer reaches the reopened page')
})

it('drops an answer that arrives after switching to another account', async () => {
  savedClaudeAccounts('ann')
  const ann = answers()
  await render()
  await waitForCondition(() => ann.size === 3, 'the first account is being read')
  harness.cleanup()
  harness = createReactHarness()
  savedClaudeAccounts('bob')
  const bob = answers()
  await render()
  await waitForCondition(() => bob.size === 3, 'the second account asks for itself')
  ann.get('spare')!('authenticated')
  await new Promise(resolve => setTimeout(resolve))
  expect(row('spare')!.textContent).toContain(words('customModels.signInReading'))
  bob.get('spare')!('unauthenticated')
  await waitForCondition(() => row('spare')!.textContent!.includes(words('subscriptions.connections.signedOut')), 'the second account has its own answer')
})
