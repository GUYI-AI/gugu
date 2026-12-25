import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { i18n } from '@/i18n'
import { createReactHarness, clickElement, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { LocalImportSources } from '@/components/settings/data-import/ImportSourceRows'
import { registerExtraImportProviders, type ImportProvider } from '@/components/settings/data-import/import-providers'
import { terminalConfigurationProvider } from '@/components/settings/data-import/terminal-configuration-provider'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@/components/settings/data-import/data-import.css'

const calls = vi.hoisted(() => ({ scanHomes: vi.fn(), importHome: vi.fn(), diffHome: vi.fn(), enqueue: vi.fn() }))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({
  scanAgentHomes: calls.scanHomes, importAgentHome: calls.importHome, diffAgentHome: calls.diffHome,
}) }))
vi.mock('@renderer/lib/ipc', async load => ({ ...await load<typeof import('@renderer/lib/ipc')>(),
  rpc: { agents: { listIcons: async () => ({
    codex: { kind: 'svg' as const, variants: [{ minSize: 0, light: '<svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>' }] },
  }) } } }))
// The queue runs the import at once, as a person's click does.
vi.mock('@/components/settings/data-import/import-queue', () => ({
  importJobs: { getSnapshot: () => [] }, cancelImport: vi.fn(), isActiveImport: () => false,
  enqueueImport: (_owner: string, target: { provider: ImportProvider }) => {
    calls.enqueue(target.provider.id)
    void target.provider.capture!().importAll(null, () => {}, new AbortController().signal)
  },
}))

const codex: AgentHomeScan = { providerId: 'codex', name: 'Codex', userRoot: '/fixture/.codex', sourceReadable: true,
  importedAt: null, needsImport: true, sourceUpdated: false, migration: false, issues: [], mcpSecrets: [], projectMcpCount: 0,
  groups: [{ id: 'settings', count: 1 }, { id: 'mcp', count: 2 }, { id: 'hooks', count: 1 }] }
const sessions: ImportProvider = { id: 'codex-sessions-fixture', label: 'Codex', iconId: 'codex', sourceId: 'codex',
  scan: async () => ({ count: 0, pending: false }), importAll: async () => ({ imported: [], existing: 0, failed: 0 }) }
const configuration = terminalConfigurationProvider('codex', sessions)
let harness: ReturnType<typeof createReactHarness>
let queryClient: QueryClient
let unregister: () => void
let language: string
beforeEach(async () => {
  calls.scanHomes.mockResolvedValue({ success: true, data: [codex] })
  calls.importHome.mockImplementation(async () => {
    calls.scanHomes.mockResolvedValue({ success: true, data: [{ ...codex, needsImport: false,
      groups: codex.groups.map(group => ({ ...group, imported: group.id === 'settings' })) }] })
    return { success: true, data: { issues: [] } }
  })
  calls.diffHome.mockResolvedValue({ success: true, data: { entries: [], issues: [] } })
  unregister = registerExtraImportProviders([sessions, configuration])
  queryClient = new QueryClient()
  language = i18n.language
  await i18n.changeLanguage('zh-CN')
  harness = createReactHarness()
})
afterEach(async () => {
  harness?.cleanup(); unregister(); queryClient.clear(); vi.clearAllMocks()
  await i18n.changeLanguage(language)
})

it('takes a terminal\'s configuration in through its app row: the ticked groups first, then the review', async () => {
  // Import counts are read per signed-in account.
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}>
    <LocalImportSources providers={[sessions, configuration]} ownerId="fixture" jobs={[]} results={[]} />
  </QueryClientProvider>, { auth: { id: 'terminal-configuration-row', nickname: 'Fixture', avatarUrl: '' }, contacts: {} })
  // One row for the app; its configuration is a category inside it, ❌ a section of its own.
  await expect.poll(() => harness.container.querySelectorAll('.gg-import-source').length).toBe(1)
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!)
  const row = () => [...harness.container.querySelectorAll('.gg-import-row')].find(element => element.textContent?.startsWith('终端配置'))!
  const box = (id: string) => row().querySelector<HTMLInputElement>(`input[value="${id}"]`)!
  await expect.poll(() => row()?.querySelectorAll('input[type="checkbox"]').length).toBe(3)
  expect([box('settings').checked, box('mcp').checked, box('hooks').checked]).toEqual([true, true, false])
  await expect.poll(() => row().querySelector('.gg-settings-row-value')?.textContent).toBe('3')
  await clickElement(box('mcp'))
  await expect.poll(() => row().querySelector('.gg-settings-row-value')?.textContent).toBe('1')
  await clickElement([...row().querySelectorAll('button')].find(button => button.textContent === '导入')!)
  expect(calls.enqueue).toHaveBeenCalledWith('codex:configuration')
  await expect.poll(() => calls.importHome.mock.calls).toEqual([[{ providerId: 'codex', groups: ['settings'] }]])
  // Imported: the choice is gone, and the review of the differences is one click away in the same row.
  await expect.poll(() => row().querySelectorAll('input[type="checkbox"]').length).toBe(0)
  await clickElement([...row().querySelectorAll('button')].find(button => button.textContent === '重新导入')!)
  await expect.poll(() => document.querySelector('[data-testid="agent-home-reimport-dialog"]')).not.toBeNull()
})

it('lists a plugin both sides changed in the row, saying the terminal switched it off, until the review settles it', async () => {
  calls.scanHomes.mockResolvedValue({ success: true, data: [{ ...codex, needsImport: false,
    groups: [{ id: 'plugins', count: 1, imported: true }] }] })
  calls.diffHome.mockResolvedValue({ success: true, data: { issues: [], entries: [
    { id: 'plugin:tool@market', path: 'tool@market', group: 'plugins', state: 'bothChanged', switchedOff: true, revision: 'r' },
  ] } })
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}>
    <LocalImportSources providers={[sessions, configuration]} ownerId="fixture" jobs={[]} results={[]} />
  </QueryClientProvider>, { auth: { id: 'asked-plugin-row', nickname: 'Fixture', avatarUrl: '' }, contacts: {} })
  await expect.poll(() => harness.container.textContent).toContain('1 项没导入')
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!)
  await expect.poll(() => harness.container.textContent).toContain('tool@market本机已停用，咕咕仍在使用')
  expect(calls.enqueue).not.toHaveBeenCalled()
})
