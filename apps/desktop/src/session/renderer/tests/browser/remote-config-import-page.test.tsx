import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { observable, runInAction } from 'mobx'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import { settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import type { RemoteHostDevice } from '@/session/shared/remote-hosts'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import type { ImportProvider } from '@/components/settings/data-import/import-providers'
import { SettingsPanel } from '@/components/SettingsPanel'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@/components/settings/settings.css'
import '@renderer/index.css'
// These settings sections never render in the model-page scenarios.
vi.mock('@/components/settings/PasswordSection', () => ({ PasswordSection: () => null }));
vi.mock('@/components/settings/AboutSection', () => ({ AboutSection: () => null }));
vi.mock('@/components/settings/HelpSection', () => ({ HelpSection: () => null }));
vi.mock('@/components/settings/AccountSection', () => ({ AccountSection: () => null }));
vi.mock('@/components/settings/DevicesSection', () => ({ DevicesSection: () => null }));
vi.mock('@/components/settings/FileStorageSection', () => ({ FileStorageSection: () => null }));
vi.mock('@/components/settings/GeneralSection', () => ({ GeneralSection: () => null }));
vi.mock('@/components/usage/UsageSection', () => ({ UsageSection: () => null }));
vi.mock('@/components/settings/PermissionsSection', () => ({ PermissionsSection: () => null }));
vi.mock('../../../../../edition-team/ui/TeamPage', () => ({ TeamPage: () => null }));
vi.mock('@/mobile/phone-device/PhoneDeviceActionsPage', () => ({ PhoneDeviceActionsPage: () => null }));

vi.mock('@/components/settings/ModelSection', () => ({ ModelSection: () => null }));

const state = vi.hoisted(() => ({ imports: [] as (string | null)[], diffs: [] as (string | null)[], imported: new Set<string>() }))
vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture' }))
vi.mock('@/platform', async original => { const actual = await original<typeof import('@/platform')>(); return { ...actual, platform: { ...actual.platform, kind: 'electron', capabilities: { ...actual.platform.capabilities, sessionHost: true } } } })
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => { const hosts = observable.map<string, { device: RemoteHostDevice }>(); return { remoteHostsStore: { hasReadDevices: true,
  hosts, start: vi.fn(), canAddMachine: false, device: (id: string) => hosts.get(id)?.device,
  connectionState: (id: string) => hosts.get(id)?.device.isOnline ? 'connected' : 'offline', cloudScope: () => null, wakeCloudComputer: vi.fn(),
} } })
const icon = vi.hoisted(() => ({ kind: 'svg' as const, variants: [{ minSize: 0, light: '<svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>' }] }))
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<typeof import('@renderer/lib/ipc')>(),
  // Provider ids come from this computer's icon table (`agentIcons`), ❌ the machine's.
  rpcOn: () => ({ agents: { listIcons: async () => { throw new Error('another machine\'s icon table is not read') } } }),
  rpc: { appSettings: { getWithMeta: async () => ({ value: { owners: {} }, defaults: { owners: {} }, overrides: {} }) },
    agents: { listIcons: async () => ({ codex: icon, claude: icon }) } },
}))
vi.mock('@/components/settings/data-import/use-external-import-providers', () => ({ useExternalImportProviders: () => ({ providers: [], historyDialog: null }) }))
// The queue runs the import at once, as a person's click does.
vi.mock('@/components/settings/data-import/import-queue', () => { const none: never[] = []; return {
  importJobs: { getSnapshot: () => none, subscribe: () => () => {} }, cancelImport: vi.fn(), cancelAutomaticImports: vi.fn(), isActiveImport: () => false,
  enqueueImport: (_owner: string, target: { provider: ImportProvider; devices: { deviceId: string | null }[] }) => {
    void target.provider.capture!().importAll(target.devices[0]!.deviceId, () => {}, new AbortController().signal)
  },
} })
// The page registers its providers; import counts find them here.
vi.mock('@/components/settings/data-import/import-providers', () => {
  const registered = new Map<string, { id: string }>()
  return { importProviders: [], importsAgents: () => false, locateImportProvider: (id: string) => registered.get(id),
    registerExtraImportProviders: (providers: readonly { id: string }[]) => {
      providers.forEach(provider => registered.set(provider.id, provider))
      return () => providers.forEach(provider => registered.delete(provider.id))
    } }
})
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async (machine: string | null = null) => ({
  scanAgentHomes: async (input: { upgradedOnly?: boolean; providerIds?: string[] }) => ({ success: true,
    data: input.upgradedOnly ? [] : (input.providerIds ?? ['codex']).map(providerId => home(machine, providerId)) }),
  importAgentHome: async () => { state.imports.push(machine); state.imported.add(machine ?? 'local'); return { success: true, data: { issues: [] } } },
  diffAgentHome: async () => { state.diffs.push(machine); return { success: true, data: { entries: [], issues: [] } } },
}) }))
function home(machine: string | null, providerId = 'codex'): AgentHomeScan {
  const imported = state.imported.has(machine ?? 'local')
  return { providerId, name: providerId === 'codex' ? 'Codex' : 'Claude Code', userRoot: `/fixture/${machine ? 'remote' : 'local'}/.${providerId}`, sourceReadable: true,
    importedAt: imported ? '2026-11-22T00:00:00.000Z' : null, needsImport: !imported, sourceUpdated: false, migration: false,
    groups: [{ id: 'settings', count: 1 }, { id: 'skills', count: 2 }, { id: 'hooks', count: 1 }], issues: [], mcpSecrets: [], projectMcpCount: 0 }
}
let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => {
  state.imports = []; state.diffs = []; state.imported.clear(); settingsDeviceStore.select('local')
  runInAction(() => { remoteHostsStore.hosts.clear(); for (const [id, label] of [['remote-a', '开发机 A'], ['remote-b', '开发机 B']]) {
    const device: RemoteHostDevice = { id, label, isOnline: true, platform: 'linux', lastSeenAt: null, sessionDigest: null, directTerminal: true, hostKind: 'server', connectVia: 'ssh' }
    remoteHostsStore.hosts.set(id, { device, link: 'open', synced: true })
  } })
  await i18n.changeLanguage('zh-CN'); await page.viewport(1280, 900); document.documentElement.dataset.theme = 'light'
  harness = createReactHarness()
  await renderWithAppProviders(harness, <SettingsPanel initialSection="data-import" onClose={vi.fn()} />, { auth: { id: 'remote-import-3515', nickname: '测试账号', avatarUrl: '' }, contacts: {} })
  await expect.element(page.getByTestId('machine-picker')).toBeVisible()
})
afterEach(() => { harness?.cleanup(); settingsDeviceStore.select('local') })
async function click(locator: ReturnType<typeof page.getByTestId>) { await act(async () => { await userEvent.click(locator) }) }
// The settings' one machine picker (DeviceScopePicker), as on the model page.
async function pickMachine(label: string) {
  await click(page.getByTestId('machine-picker'))
  await click(page.getByRole('menuitem', { name: new RegExp(label) }))
}
async function capture(name: string) {
  if (import.meta.env.VITE_IMPORT_MACHINE_CAPTURE !== '1') return
  await document.fonts.ready
  await page.screenshot({ path: `../../../../../../../test-results/remote-config-import-3515/${name}.png` })
}
// The app row of a CLI on the picked machine, and its Terminal configuration category once folded out.
// By its fold button's name: the row's text starts with the app's mark, whose svg title is the vendor (Codex's is OpenAI).
const appRow = (name: string) => [...document.querySelectorAll<HTMLElement>('.gg-import-source')].find(row => row.querySelector(`[aria-expanded][aria-label="${name}"]`))
const configurationRow = () => [...document.querySelectorAll<HTMLElement>('.gg-import-row')].find(row => row.textContent?.startsWith('终端配置'))
const button = (row: HTMLElement | undefined, name: string) => [...row?.querySelectorAll('button') ?? []].find(element => element.textContent === name)
async function unfold(name: string) {
  await expect.poll(() => appRow(name)).toBeTruthy()
  await act(async () => { appRow(name)!.querySelector<HTMLButtonElement>('[aria-expanded=false]')?.click() })
  await expect.poll(() => configurationRow()).toBeTruthy()
}
it('shows a machine as This computer shows itself: one row per app, its terminal configuration a category inside', async () => {
  await pickMachine('开发机 A')
  await expect.poll(() => document.querySelectorAll('.gg-import-source').length).toBe(2)
  expect(page.getByText('终端配置', { exact: true }).elements().filter(element => element.closest('.gg-settings-group-title, h2, h3'))).toHaveLength(0)
  await unfold('Codex')
  expect([...configurationRow()!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map(box => [box.value, box.checked]))
    .toEqual([['settings', true], ['skills', true], ['hooks', false]])
})
it('imports and reopens the diff on A, then switches the same rows to B without importing on mount', async () => {
  await capture('local')
  expect(state.imports).toEqual([])
  await pickMachine('开发机 A')
  expect(settingsDeviceStore.selected).toBe('remote-a')
  await unfold('Codex')
  await capture('remote-first-import')
  await act(async () => { button(configurationRow(), '导入')!.click() })
  await expect.poll(() => button(configurationRow(), '重新导入')).toBeTruthy()
  expect(state.imports).toEqual(['remote-a'])
  await capture('remote-imported')
  await act(async () => { button(configurationRow(), '重新导入')!.click() })
  await expect.element(page.getByTestId('agent-home-reimport-dialog')).toBeVisible()
  expect(state.diffs).toContain('remote-a')
  expect(state.diffs).not.toContain(null)
  await click(page.getByRole('button', { name: '取消', exact: true }))
  await pickMachine('开发机 B')
  expect(settingsDeviceStore.selected).toBe('remote-b')
  await unfold('Codex')
  await expect.poll(() => button(configurationRow(), '导入')).toBeTruthy()
  expect(state.imports).toEqual(['remote-a'])
})
