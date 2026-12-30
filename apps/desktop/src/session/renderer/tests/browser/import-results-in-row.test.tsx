import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { i18n } from '@/i18n'
import { UI_EVENTS } from '@/lib/uiEvents'
import { SettingsPanel } from '@/components/SettingsPanel'
import { importProviders } from '@/components/settings/data-import/import-providers'
import { importedSourceHistory, importSourceCounts } from '@/components/settings/data-import/import-replicas'
import { agentHomeUpgradeResults } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { agentConfigList } from '@renderer/lib/stores/live/agent-config-list'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import '@/styles/tokens.css'
import '@/components/settings/settings.css'
import '@renderer/index.css'

const reads = vi.hoisted(() => ({ models: null as Promise<void> | null, settings: null as Promise<void> | null }))
const state = vi.hoisted(() => ({ jobs: [] as unknown[], signIn: 'unauthenticated', stored: [] as unknown[], historyFails: false, historyCount: 1, openHistory: vi.fn(async () => {}), cancel: vi.fn() }))
vi.mock('@gugu/core/cloud/config', async load => ({ ...await load<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture' }))
vi.mock('@/platform', async load => { const actual = await load<typeof import('@/platform')>(); return { ...actual, platform: { ...actual.platform, kind: 'electron', capabilities: { ...actual.platform.capabilities, sessionHost: true } } } })
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { hasReadDevices: true, hosts: new Map(), start: vi.fn(), canAddMachine: false, device: () => undefined, connectionState: () => 'offline', cloudScope: () => null } }))
vi.mock('@renderer/lib/stores/live/agent-config-list', async () => {
  const { replica } = await import('@/lib/replica')
  return { agentConfigList: replica({ name: 'agentConfigList', scope: 'account', read: async () => ({ claude: { auth: { status: { kind: state.signIn }, login: null } } }) as never }) }
})
vi.mock('@renderer/lib/ipc', async load => {
  const api = { agents: { listIcons: async () => ({}) },
    appSettings: { getWithMeta: async () => {
      await reads.settings
      return { value: { owners: { 'import-results': { automatic: false, sources: ['codex'], categoryResults: state.stored } } }, defaults: { owners: {} }, overrides: {} }
    } },
    sessionHistory: { list: async () => ({ local: { pending: 0 }, countsBySource: { 'claude-code': 0, codex: 0 }, rows: [] }) },
    sessionImport: { scanCodexTasks: async () => ({ status: 'ready', rows: reads.models ? [{}, {}] : [], blocked: [] }), scanEnvironmentImport: async () => ({ absent: true, items: [], count: 0 }) } }
  return { ...await load<typeof import('@renderer/lib/ipc')>(), rpcOn: () => api, rpc: api }
})
vi.mock('@/components/settings/data-import/use-external-import-providers', () => {
  const providers = [{ id: 'cursor', label: 'Cursor', iconId: 'cursor', localOnly: true, historyOnly: true, scan: async () => ({ count: 0, pending: false }),
    importAll: async () => ({ imported: [], existing: 0, failed: 0 }), openImportedSession: state.openHistory,
    listHistory: async () => { if (state.historyFails) throw new Error('unreadable'); return Array.from({ length: state.historyCount }, (_, i) => ({ title: i ? `Conversation ${i}` : 'Read-only conversation', projectId: null, sessionId: `cursor-${i + 1}`, importedAt: 1 })) } }]
  return { useExternalImportProviders: () => ({ providers, historyDialog: null }) }
})
vi.mock('@/components/settings/data-import/import-queue', async load => ({ ...await load<object>(), cancelImport: state.cancel,
  importJobs: { getSnapshot: () => state.jobs, subscribe: () => () => {} } }))
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({
  listCustomModels: async () => {
    await reads.models
    return { success: true, data: reads.models ? [{ pendingImport: true, discovered: { source: 'codex-provider' } }] : [] }
  },
  refreshAuthStatus: async () => ({ success: true, data: { kind: state.signIn } }),
  diffAgentHome: async () => ({ success: true, data: { entries: [], issues: [] } }),
  scanAgentHomes: async (input: { providerIds?: string[] }) => ({ success: true, data: (input.providerIds ?? ['claude', 'codex']).filter(id => id === 'claude' || id === 'codex').map(providerId => ({
    providerId, name: providerId === 'claude' ? 'Claude Code' : 'Codex', userRoot: '/fixture', sourceReadable: true, importedAt: '2026-12-01T00:00:00Z', needsImport: false, sourceUpdated: false,
    migration: false, groups: [], issues: [], mcpSecrets: [], projectMcpCount: 0,
    ...(providerId === 'claude' ? { upgraded: true, upgradeSignIn: 'relogin', historyImport: { imported: 68, skipped: 0, sessionBytes: 1, limitBytes: 2 },
      upgradeIssues: [{ path: 'plugins/market.json', reason: 'unreadable' }] }
      : { nativeHistory: { removed: 0, pending: 0, retained: 0, unowned: 0 } }),
  })) }),
}) }))

let harness: ReturnType<typeof createReactHarness>
let language: string
beforeEach(async () => {
  reads.models = null; reads.settings = null
  state.jobs = []; state.stored = []; state.signIn = 'unauthenticated'; state.historyFails = false; state.historyCount = 1; vi.clearAllMocks()
  language = i18n.language
  await i18n.changeLanguage('zh-CN'); await page.viewport(1280, 1000)
  harness = createReactHarness()
})
afterEach(async () => { harness.cleanup(); await i18n.changeLanguage(language) })

async function open() {
  // This checks the rows, not how quickly the settings pane's lazy chunk loads.
  await import('@/components/settings/data-import/DesktopDataImportSection')
  await renderWithAppProviders(harness, <SettingsPanel initialSection="data-import" onClose={vi.fn()} />, { auth: { id: 'import-results', nickname: 'Fixture', avatarUrl: '' }, contacts: {} })
  await expect.poll(() => row('Claude Code')).toBeTruthy()
  await act(async () => { await Promise.allSettled([importSourceCounts.refresh(), importedSourceHistory.refresh(), agentHomeUpgradeResults.refresh(), agentConfigList.refresh(null)]) })
}
const row = (name: string) => [...document.querySelectorAll<HTMLElement>('.gg-import-source')].find(element => element.querySelector(`[aria-label="${name}"]`))
const summary = (name: string) => row(name)?.querySelector('.gg-settings-row-description')?.textContent
const button = (name: string, label: string) => [...row(name)?.querySelectorAll('button') ?? []].find(element => element.textContent === label)
const unfold = (name: string) => clickElement(row(name)!.querySelector<HTMLElement>('[aria-expanded="false"]')!)
const details = (name: string) => document.getElementById(row(name)!.querySelector('[aria-controls]')!.getAttribute('aria-controls')!)!
const failedTask = { id: 'gone', title: 'Old script', category: 'tasks', status: 'failed', reason: 'source-missing' }

it('waits for pending models before publishing the available count, without blocking unrelated history', async () => {
  const models = Promise.withResolvers<void>()
  reads.models = models.promise
  await open()
  await expect.poll(() => summary('Cursor')).toBe('已导入 1 个会话')
  const before = { summary: summary('Codex'), disabled: button('Codex', '全部导入')?.disabled }
  await act(async () => { models.resolve() })
  await expect.poll(() => summary('Codex')).toBe('检测到 3 项数据')
  expect(before).toEqual({ summary: i18n.t('settings.dataImport.reading', { ns: 'main' }), disabled: true })
  expect(button('Codex', '全部导入')?.disabled).toBe(false)
})

it('waits for stored results before adding their sessions to the upgrade count', async () => {
  const settings = Promise.withResolvers<void>()
  reads.settings = settings.promise
  state.stored = [{ providerId: 'claude-code', finishedAt: 1, items: [], sessions: 3 }]
  await open()
  await expect.poll(() => button('Claude Code', '重新登录')).toBeTruthy()
  await unfold('Claude Code')
  const before = { summary: summary('Claude Code'), detail: details('Claude Code').textContent }
  await act(async () => { settings.resolve() })
  await expect.poll(() => summary('Claude Code')).toContain('已导入 71 个会话')
  expect(details('Claude Code').textContent).toContain('已导入 71 个会话')
  expect(before.summary).toContain(i18n.t('settings.dataImport.reading', { ns: 'main' }))
  expect(before.detail).not.toContain('已导入 68 个会话')
})

it('says each app\'s result in its own row, in one list', async () => {
  state.stored = [{ providerId: 'codex', finishedAt: 1, items: [failedTask], sessions: 93 }]
  await open()
  await expect.poll(() => summary('Claude Code')).toContain('已导入 68 个会话，1 项没导入')
  await expect.poll(() => summary('Codex')).toBe('已导入 93 个会话，1 项没导入')
  expect([...document.querySelectorAll('.gg-data-import .gg-settings-group')].length).toBe(2)
  const text = document.querySelector('.gg-data-import')!.textContent
  for (const gone of ['ChatGPT', '配置迁移结果', '导入结果', '导入历史', '已移走 0 条', '检测到 0 项']) expect(text).not.toContain(gone)
  await unfold('Claude Code')
  expect(details('Claude Code').textContent).toContain('plugins/market.json: 无法读取此文件')
  await unfold('Codex')
  expect(details('Codex').textContent).toContain('Old script找不到原文，已跳过')
})

it('asks to sign in again only while the agent is signed out, and stops once it is signed in', async () => {
  await open()
  await expect.poll(() => summary('Claude Code')).toContain('需要重新登录')
  const opened = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, opened, { once: true })
  await clickElement(button('Claude Code', '重新登录')!)
  expect(opened.mock.calls[0]![0].detail.section).toBe('model')
  // The upgrade's record still says `relogin`; the sign-in itself has changed.
  state.signIn = 'authenticated'
  await act(async () => { await agentConfigList.refresh(null) })
  await expect.poll(() => summary('Claude Code')).toBe('已导入 68 个会话，1 项没导入')
  expect(button('Claude Code', '重新登录')).toBeUndefined()
})

it('opens read-only history from its app\'s row', async () => {
  state.jobs = [{ id: '1', ownerId: 'import-results', state: 'finished', done: 1, total: 1, devices: [{ deviceId: null, deviceName: '', count: 1 }], provider: { id: 'cursor', label: 'Cursor' } }]
  await open()
  await expect.poll(() => summary('Cursor')).toBe('已导入 1 个会话')
  await unfold('Cursor')
  expect(details('Cursor').textContent).toBe('Read-only conversation')
  await clickElement([...details('Cursor').querySelectorAll<HTMLElement>('[role="button"]')].find(element => element.textContent === 'Read-only conversation')!)
  expect(state.openHistory).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'cursor-1' }), null)
})

it('folds a long history after five rows', async () => {
  state.historyCount = 300
  await open()
  await expect.poll(() => summary('Cursor')).toBe('已导入 300 个会话')
  await unfold('Cursor')
  expect(details('Cursor').querySelectorAll('[role="button"]')).toHaveLength(5)
  await clickElement([...details('Cursor').querySelectorAll('button')].find(element => element.textContent === '查看全部 300 个')!)
  expect(details('Cursor').querySelectorAll('[role="button"]')).toHaveLength(300)
})

it('says an app could not be read in full when its saved history fails to load', async () => {
  state.historyFails = true
  await open()
  await expect.poll(() => summary('Cursor')).toBe('部分来源暂不可读取')
})

it('shows a running import in the app\'s row, and cancels all of that app\'s imports there', async () => {
  const job = (id: string, providerId: string, jobState: string) => ({ id, ownerId: 'import-results', state: jobState, done: 12, total: 94, devices: [{ deviceId: null, deviceName: '', count: 94 }],
    provider: importProviders.find(provider => provider.id === providerId) })
  state.jobs = [job('2', 'codex:configuration', 'queued'), job('1', 'codex', 'running')]
  await open()
  await expect.poll(() => row('Codex')?.querySelector('[role="status"]')?.textContent).toBe('12/94')
  await clickElement(button('Codex', '取消')!)
  expect(state.cancel.mock.calls.map(([id]) => id).sort()).toEqual(['1', '2'])
})
