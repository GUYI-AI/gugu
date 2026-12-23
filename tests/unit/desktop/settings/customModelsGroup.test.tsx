// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CustomModelsGroup } from '@/components/settings/CustomModelsGroup'
import { queryClient } from '@/lib/replica'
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
  useAgents: () => ({ state: 'value', value: [] }),
}))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async (machine: string | null) => ({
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
  runtime.rows = [connection]
  runtime.test.mockReset()
  runtime.remove.mockReset()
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
