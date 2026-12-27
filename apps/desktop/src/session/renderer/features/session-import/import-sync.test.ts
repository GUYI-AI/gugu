import { beforeEach, expect, it, vi } from 'vitest'
import { syncImports } from '@/components/settings/data-import/import-sync'
import { registerExtraImportProviders, type ImportProvider } from '@/components/settings/data-import/import-providers'
import { terminalAppProvider } from '@/components/settings/data-import/terminal-configuration-provider'

const host = vi.hoisted(() => ({
  user: 'owner', settings: vi.fn(), enqueue: vi.fn(), list: vi.fn(), read: vi.fn(), diff: vi.fn(),
}))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { getSnapshot: () => ({ user: { id: host.user } }) } }))
vi.mock('@/i18n', () => ({ i18n: { getFixedT: () => (key: string) => key } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ warn: vi.fn() }) }))
vi.mock('@renderer/features/settings/app-settings-client', () => ({ fetchAppSettingValue: host.settings }))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  agentConfigImportHomes: { reread: host.list }, agentHome: { reread: host.read }, readAgentHomeDiff: host.diff,
}))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ errorText: String }))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: vi.fn() }))
vi.mock('@renderer/features/session-import/import-source', () => ({ LOCAL_IMPORT_DEVICE: null, resolveImportSource: vi.fn() }))
vi.mock('@/components/settings/data-import/import-queue', () => ({ enqueueImport: host.enqueue }))
vi.mock('@/components/settings/data-import/environment-import-providers', () => ({
  outsideEnvironmentProviders: [], withCodexTaskImport: (source: ImportProvider) => source,
}))

const ids = ['claude', 'codex', 'kimi', 'qwen', 'antigravity']
const homes = ids.map(providerId => ({ providerId, name: providerId }))
const settings = (sources = ids.map(id => id + ':configuration')) =>
  ({ owners: { owner: { automatic: true, sources, categories: ['configuration'] } } })

beforeEach(() => {
  vi.clearAllMocks()
  host.user = 'owner'
  host.settings.mockResolvedValue(settings())
  host.list.mockResolvedValue([...homes, homes[2]])
  host.read.mockResolvedValue({ sourceReadable: true, groups: [{ id: 'plugins', count: 1, imported: true }] })
  host.diff.mockResolvedValue({ entries: [{ group: 'plugins', state: 'userChanged' }], issues: [] })
})

it.each([true, false])('syncs each selected local configuration exactly once with the Import page open: %s', async open => {
  const close = registerExtraImportProviders([...ids.slice(2), 'remote-only'].map(id => terminalAppProvider(id, id)))
  if (!open) close()
  try {
    host.settings.mockResolvedValue(settings([...ids, 'remote-only'].map(id => id + ':configuration')))
    await syncImports('owner')
    expect(host.list.mock.calls).toEqual([[null]])
    expect(host.read.mock.calls.map(([device, id]) => [device, id]).sort()).toEqual(ids.map(id => [null, id]).sort())
    expect(host.enqueue.mock.calls.map(([, job]) => job.provider.agentHome).sort()).toEqual([...ids].sort())
  } finally { close() }
})

it('does not enqueue a source disconnected while it was scanned', async () => {
  host.settings.mockResolvedValueOnce(settings(['kimi:configuration'])).mockResolvedValue(settings([]))
  await syncImports('owner')
  expect(host.read.mock.calls).toEqual([[null, 'kimi']])
  expect(host.enqueue).not.toHaveBeenCalled()
})

it('stops before scanning when discovery spans an account switch', async () => {
  host.list.mockImplementation(async () => { host.user = 'other'; return homes })
  await syncImports('owner')
  expect(host.read).not.toHaveBeenCalled()
  expect(host.enqueue).not.toHaveBeenCalled()
})

it('keeps independent built-in sources available if inventory cannot be read', async () => {
  host.list.mockRejectedValue(new Error('offline'))
  await syncImports('owner')
  expect(host.enqueue.mock.calls.map(([, job]) => job.provider.agentHome).sort()).toEqual(['claude', 'codex'])
})
