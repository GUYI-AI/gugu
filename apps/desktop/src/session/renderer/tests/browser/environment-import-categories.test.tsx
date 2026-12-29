import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { i18n } from '@/i18n'
import { createReactHarness, clickElement } from '../../../../../../../tests/support/testHarness'
import type { ImportJob } from '@/components/settings/data-import/import-queue'
import { LocalImportSources } from '@/components/settings/data-import/ImportSourceRows'
import { ImportSyncSettings } from '@/components/settings/data-import/ImportSyncSettings'
import type { ImportProvider } from '@/components/settings/data-import/import-providers'
import { ENVIRONMENT_IMPORT_CATEGORIES } from '@shared/core/session-import/environment-import'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@/components/settings/data-import/data-import.css'

const state = vi.hoisted(() => ({
  counts: {} as Record<string, number | null | 'error' | 'unknown' | 'pending' | 'denied-after-count'>,
  jobs: [] as ImportJob[], enqueue: vi.fn(), refresh: vi.fn(), cancel: vi.fn(), cancelAutomatic: vi.fn(),
  owners: { fixture: { automatic: true, sources: ['codex'], categories: ['tasks'] as string[] } },
  update: vi.fn(),
  createGroup: vi.fn(async (name: string) => ({ chat_id: `group:${name}` })),
  chats: [] as Array<{ id: string; kind: 'group'; name: string }>,
  confirmNewAgent: vi.fn(async (): Promise<{ confirmed: boolean } | null> => ({ confirmed: false })),
  listIcons: vi.fn(async () => ({
    codex: { kind: 'svg' as const, variants: [{ minSize: 0, light: '<svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>' }] },
  })),
}))
vi.mock('@renderer/lib/ipc', async load => ({
  ...await load<typeof import('@renderer/lib/ipc')>(),
  rpc: { agents: { listIcons: state.listIcons } },
}))
vi.mock('@/lib/replica', async load => ({ ...await load<typeof import('@/lib/replica')>(),
  useReplicas: (_source: unknown, keys: [string, string | null][]) => keys.map(([id, deviceId]) => state.counts[id] === 'error'
    ? { state: 'error', error: new Error('fixture'), retry: async () => { state.refresh(id, deviceId) } }
    : state.counts[id] === null ? { state: 'value', value: null }
    : state.counts[id] === 'unknown' ? { state: 'unknown' }
    // A refresh that failed after an earlier count: the replica keeps the old value beside the error.
    : state.counts[id] === 'denied-after-count' ? { state: 'value', value: { count: 0, pending: false }, error: new Error('import-permission-denied:skills') }
    : { state: 'value', value: { count: typeof state.counts[id] === 'number' ? state.counts[id] : 0, pending: state.counts[id] === 'pending' } }),
}))
vi.mock('@/components/settings/data-import/import-replicas', () => ({ importSourceCounts: { refresh: state.refresh }, importedSourceHistory: {} }))
vi.mock('@/components/settings/data-import/import-queue', () => ({
  importJobs: { getSnapshot: () => state.jobs },
  enqueueImport: state.enqueue, cancelImport: state.cancel, cancelAutomaticImports: state.cancelAutomatic,
  isActiveImport: (job: { state: string }) => ['running', 'queued', 'cancelling'].includes(job.state),
}))
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({
  settings: { state: 'value', value: { value: { owners: state.owners } } }, refresh: state.refresh,
}) }))
vi.mock('@/components/settings/data-import/import-sync-preferences', () => ({
  importSettingsForOwner: (stored: { owners: typeof state.owners }, id: 'fixture') => stored.owners[id],
  updateImportSettings: async (id: 'fixture', change: (before: typeof state.owners.fixture) => typeof state.owners.fixture) => {
    state.update(id); state.owners[id] = change(state.owners[id])
  },
}))
vi.mock('@renderer/features/settings/subscriptions/agent-home-upgrade-notice', async () => {
  const { replica } = await import('@/lib/replica')
  return { agentHomeUpgradeResults: replica({ name: 'agentHomeUpgradeResults', scope: 'device', read: async () => [] }) }
})
vi.mock('@/components/settings/data-import/import-sync', () => ({ syncImports: vi.fn() }))
vi.mock('@/lib/chat', () => ({ chatService: { createGroupChat: state.createGroup } }))
vi.mock('@/lib/groups/inviteConfirm', () => ({ confirmNewAgent: state.confirmNewAgent }))
vi.mock('@/store/chatContext', async load => ({ ...await load<typeof import('@/store/chatContext')>(), useChatStore: () => ({ chats: state.chats, identitiesById: {} }) }))
vi.mock('@/store/auth', async load => ({ ...await load<typeof import('@/store/auth')>(), useAuth: () => ({ user: { id: 'fixture' } }) }))

/** Source rows draw agent icons, which read through react-query. */
let queryClient: QueryClient
const withQueries = (node: ReactNode) => <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>

const known = <T,>(value: T) => ({ state: 'value' as const, value, stale: false, error: null })
const results = known([])

const providers: ImportProvider[] = ENVIRONMENT_IMPORT_CATEGORIES.map((category, index) => ({
  id: category === 'tasks' ? 'codex' : `codex:${category}`, label: 'Codex', sourceLabel: 'Codex', sourceId: 'codex',
  category, iconId: 'codex', scan: async () => ({ count: index + 1, pending: false }),
  importAll: async () => ({ imported: [], existing: 0, failed: 0 }),
}))
let harness: ReturnType<typeof createReactHarness>
let language: string
let viewport: { width: number; height: number }
beforeEach(async () => {
  vi.clearAllMocks()
  state.jobs = []
  state.enqueue.mockReset()
  state.chats = []
  queryClient = new QueryClient()
  providers.forEach((provider, index) => { state.counts[provider.id] = index + 1 })
  state.owners.fixture = { automatic: true, sources: ['codex'], categories: ['tasks'] }
  language = i18n.language; viewport = { width: innerWidth, height: innerHeight }
  await i18n.changeLanguage('zh-CN'); await page.viewport(900, 800)
  harness = createReactHarness(); harness.container.className = 'gugu-skin emlight'
  Object.assign(harness.container.style, { width: '620px', padding: '24px', fontFamily: 'system-ui, sans-serif', background: 'var(--bg)', color: 'var(--fg)' })
})
afterEach(async () => {
  try {
    harness?.cleanup()
  } finally {
    await queryClient.cancelQueries()
    queryClient.clear()
    await i18n.changeLanguage(language)
    await page.viewport(viewport.width, viewport.height)
  }
})

/** The group prompt (ImportGroupPrompt) before agents are imported: one of its answers. */
async function answerGroupPrompt(answer: 'new' | 'alone' | 'existing-open') {
  await expect.poll(() => document.querySelector(`[data-testid="import-group-${answer}"]`)).toBeTruthy()
  await clickElement(document.querySelector<HTMLElement>(`[data-testid="import-group-${answer}"]`)!)
}

/** The source row's own 「全部导入」. */
const importAll = () => [...harness.container.querySelectorAll<HTMLButtonElement>('.gg-import-source button')].find(button => button.textContent === '全部导入')!

it('opens every source folded, whichever source it is', async () => {
  const history = { ...providers[0]!, id: 'cursor', sourceId: undefined, sourceLabel: undefined, label: 'Cursor', historyOnly: true }
  state.counts[history.id] = 2
  await harness.render(withQueries(<LocalImportSources providers={[...providers, history]} ownerId="fixture" jobs={[]} results={results} />))
  const toggles = [...harness.container.querySelectorAll<HTMLButtonElement>('.gg-import-source [aria-expanded]')]
  expect(toggles.map(toggle => toggle.getAttribute('aria-label'))).toEqual(['Codex', 'Cursor'])
  expect(toggles.map(toggle => toggle.getAttribute('aria-expanded'))).toEqual(['false', 'false'])
  await clickElement(toggles[0]!)
  expect(toggles.map(toggle => toggle.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
})

it('renders all four real category rows and queues only the selected category or all four', async () => {
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />))
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!)
  const rows = [...harness.container.querySelectorAll('.gg-import-row')]
  expect(rows.map(row => row.querySelector('.gg-settings-row-title')?.textContent)).toEqual([
    '任务1', '终端配置2', '技能3', '连接器4',
  ])
  expect(harness.container.querySelector('.gg-import-source')!.textContent).toContain('10')
  await clickElement(rows[2]!.querySelector('button')!)
  expect(state.enqueue).toHaveBeenCalledTimes(1)
  expect(state.enqueue.mock.calls[0]![1].provider.category).toBe('skills')
  state.enqueue.mockClear()
  await clickElement(importAll())
  // Tasks make agents: nothing is queued before the person says which group they go into.
  await expect.poll(() => document.querySelector('[data-testid="import-group-prompt"]')?.textContent).toContain('把 1 个 Codex agent 放到哪')
  // No group of theirs yet: only the two answers, no 「放进已有的群…」.
  expect(document.querySelector('[data-testid="import-group-new"]')?.textContent).toBe('新建群（推荐）')
  expect(document.querySelector('[data-testid="import-group-existing-open"]')).toBeNull()
  expect(state.enqueue).not.toHaveBeenCalled()
  await answerGroupPrompt('new')
  await expect.poll(() => state.enqueue.mock.calls.length).toBe(4)
  expect(state.createGroup).toHaveBeenCalledWith('Codex 导入', 'fixture', [])
  expect(state.enqueue.mock.calls.map(call => [call[1].provider.category, call[1].group?.chatId ?? null])).toEqual([
    ['tasks', 'group:Codex 导入'], ['configuration', null], ['skills', null], ['connectors', null],
  ])
  expect(harness.container.textContent).not.toContain('·')
  await document.fonts.ready
  await page.screenshot({ path: '../../../../../../../test-results/environment-import-categories-zh.png', element: harness.container })
})

it('offers the person\'s own groups only behind 「放进已有的群…」, picked in the shared pick sheet', async () => {
  state.chats = [{ id: 'chat-weekly', kind: 'group', name: '周会' }]
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />))
  await clickElement(importAll())
  await answerGroupPrompt('existing-open')
  await expect.poll(() => document.querySelector('[data-testid="import-group-existing"] [data-pick-row="chat-weekly"]')).toBeTruthy()
  expect(document.querySelector('[data-testid="import-group-existing"]')?.textContent).toContain('选一个群')
  state.confirmNewAgent.mockResolvedValueOnce(null)
  await clickElement(document.querySelector<HTMLElement>('[data-testid="import-group-existing"] [data-pick-row="chat-weekly"]')!)
  await expect.poll(() => state.confirmNewAgent.mock.calls.length).toBe(1)
  expect(state.enqueue).not.toHaveBeenCalled()
  await clickElement(document.querySelector<HTMLElement>('[data-testid="import-group-existing"] [data-pick-row="chat-weekly"]')!)
  await expect.poll(() => state.enqueue.mock.calls.length).toBe(4)
  expect(state.confirmNewAgent).toHaveBeenLastCalledWith('chat-weekly')
  expect(state.createGroup).not.toHaveBeenCalled()
  expect(state.enqueue.mock.calls.map(call => [call[1].provider.category, call[1].group?.chatId ?? null])).toEqual([
    ['tasks', 'chat-weekly'], ['configuration', null], ['skills', null], ['connectors', null],
  ])
})

it('a failed category never becomes a complete total or blocks another category from importing', async () => {
  state.counts['codex:skills'] = 'error'
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />))
  const rows = [...harness.container.querySelectorAll('.gg-import-row')]
  expect(importAll().disabled).toBe(true)
  expect(harness.container.querySelector('.gg-import-source')!.textContent).not.toContain(i18n.t('settings.dataImport.reading', {ns:'main'}))
  expect(harness.container.textContent).toContain('部分来源暂不可读取')
  expect(harness.container.querySelector('.gg-import-source')!.textContent).not.toContain('7')
  await clickElement(rows[2]!.querySelector('button')!)
  expect(state.refresh).toHaveBeenCalledWith('codex:skills', null)
  await clickElement(rows[1]!.querySelector('button')!)
  expect(state.enqueue.mock.calls[0]![1].provider.category).toBe('configuration')
})

it('says a refresh that lost permission instead of the count it had before', async () => {
  state.counts['codex:skills'] = 'denied-after-count'
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />))
  const source = harness.container.querySelector('.gg-import-source')!.textContent
  expect(source).toContain('无权读取 skills')
  expect(importAll().disabled).toBe(true)
})

it('distinguishes absent sources from a model count that has not arrived', async () => {
  providers.forEach(provider => { state.counts[provider.id] = null })
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results}
    modelImports={{ state: 'unknown' }} />))
  expect(harness.container.querySelector('.gg-import-source')?.textContent).toContain(i18n.t('settings.dataImport.reading', { ns: 'main' }))
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results}
    modelImports={known({ count: () => 0, open: vi.fn() })} />))
  expect(harness.container.querySelector('.gg-import-source')).toBeNull()
})

it('reports failed model reads, including failed refreshes, without hiding known categories', async () => {
  const error = new Error('fixture')
  const retry = vi.fn(async () => {})
  for (const models of [{ state: 'error' as const, error, retry },
    { ...known({ count: () => 1, open: vi.fn() }), error, retry }]) {
    await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} modelImports={models} />))
    expect(harness.container.querySelector('.gg-import-source')!.textContent).toContain('部分来源暂不可读取')
    expect(importAll().disabled).toBe(true)
    const rows = [...harness.container.querySelectorAll('.gg-import-row')]
    expect(rows[0]!.querySelector('button')!.disabled).toBe(false)
    await clickElement(rows.at(-1)!.querySelector('button')!)
  }
  expect(retry).toHaveBeenCalledTimes(2)
})

it('keeps known details beside a failed results refresh without claiming a complete summary', async () => {
  const stored = known([{ providerId: 'codex', finishedAt: 1, sessions: 3, items: [
    { id: 'one', title: 'Earlier task', category: 'tasks' as const, status: 'failed' as const },
  ] }])
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]}
    results={{ ...stored, error: new Error('fixture') }} />))
  expect(harness.container.querySelector('.gg-import-source')!.textContent).toContain('部分来源暂不可读取')
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!)
  expect(harness.container.textContent).toContain('Earlier task')
})

it('persists selected sync categories and reads the saved range after remount', async () => {
  await harness.render(withQueries(<ImportSyncSettings ownerId="fixture" />))
  await clickElement([...harness.container.querySelectorAll('button')].find(button => button.textContent === '自定义')!)
  const labels = () => [...document.querySelectorAll('label.gg-import-checkbox')]
  await expect.poll(() => labels().length).toBe(5)
  await clickElement(labels().find(label => label.textContent === '技能')!.querySelector('[role="checkbox"]')!)
  await clickElement([...document.querySelectorAll('button')].find(button => button.textContent === '保存')!)
  await expect.poll(() => state.owners.fixture.categories).toEqual(['tasks', 'skills'])
  expect(state.cancelAutomatic).toHaveBeenCalledWith('fixture', ['tasks', 'skills'])
  harness.cleanup(); harness = createReactHarness()
  await harness.render(withQueries(<ImportSyncSettings ownerId="fixture" />))
  expect(harness.container.textContent).toContain('已选择 2 个类别')
})

it('keeps read-only history sources distinct from resumable native tasks', async () => {
  const history = { ...providers[0]!, id: 'cursor', sourceId: undefined, sourceLabel: undefined,
    label: 'Cursor', historyOnly: true };
  state.counts[history.id] = 2;
  await harness.render(withQueries(<LocalImportSources providers={[history]} ownerId="fixture" jobs={[]} results={results} />));
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!);
  expect(harness.container.textContent).toContain('只读历史记录');
  expect(harness.container.querySelectorAll('.gg-import-row')).toHaveLength(1);
  expect(harness.container.textContent).not.toContain('任务');
});

it.each(['unknown', 'pending'] as const)('continues checking a genuinely %s source', async stateName => {
  state.counts.codex = stateName;
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />));
  expect(harness.container.querySelector('.gg-import-source')!.textContent).toContain(i18n.t('settings.dataImport.reading', { ns: 'main' }));
  expect(harness.container.querySelector('.gg-import-row button')!.hasAttribute('disabled')).toBe(true);
});

it('shows a confirmed empty native source without a perpetual checking label', async () => {
  providers.forEach(provider => { state.counts[provider.id] = 0 });
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} />));
  expect(harness.container.querySelector('.gg-import-source')!.textContent).toContain(i18n.t('settings.dataImport.nothingToImport', { ns: 'main' }));
  expect(harness.container.textContent).not.toContain(i18n.t('settings.dataImport.reading', { ns: 'main' }));
  expect(harness.container.querySelector('.gg-import-row')).not.toBeNull();
  expect(harness.container.querySelector('.gg-import-row button')).toBeNull();
});


it('queues the four existing categories before opening model confirmation and never adds models to sync', async () => {
  const open = vi.fn();
  const modelImports = { count: (source: string) => source === 'codex' ? 2 : 0, open };
  state.enqueue.mockImplementation((ownerId: string, target: { provider: ImportProvider }) => {
    state.jobs.push({ ...target, ownerId, id: target.provider.id, state: 'queued', devices: [], done: 0, total: 0 });
  });
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} modelImports={known(modelImports)} />));
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!);
  const rows = [...harness.container.querySelectorAll('.gg-import-row')];
  expect(rows.at(-1)?.textContent).toContain('模型配置2');
  await clickElement(importAll());
  await answerGroupPrompt('alone');
  expect(state.enqueue.mock.calls.map(call => [call[1].provider.category, call[1].group ?? null])).toEqual(ENVIRONMENT_IMPORT_CATEGORIES.map(category => [category, null]));
  expect(open).not.toHaveBeenCalled();
  state.jobs = state.jobs.map(job => ({ ...job, state: 'finished', finishedAt: Date.now() }));
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={state.jobs} results={results} modelImports={known(modelImports)} />));
  await expect.poll(() => open.mock.calls).toEqual([['codex']]);
});

it('imports only a candidate model without enqueueing an automatic import category', async () => {
  const open = vi.fn();
  providers.forEach(provider => { state.counts[provider.id] = 0 });
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} modelImports={known({ count: () => 1, open })} />));
  await clickElement(importAll());
  expect(state.enqueue).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledWith('codex');
});

it.each([false, true])('shows the model configuration completion check with no pending channels (saved=%s)', async hasSaved => {
  await harness.render(withQueries(<LocalImportSources providers={providers} ownerId="fixture" jobs={[]} results={results} modelImports={known({ count: () => 0, hasSaved: () => hasSaved, open: vi.fn() })} />));
  await clickElement(harness.container.querySelector('.gg-import-source [aria-expanded]')!);
  const row = [...harness.container.querySelectorAll('.gg-import-row')].find(row => row.textContent?.includes('模型配置'))!;
  expect(row.textContent).toContain(hasSaved ? '已导入' : '无待确认');
  expect(row.querySelector('button')).toBeNull();
  expect(row.querySelector('[role="status"] svg')).not.toBeNull();
  expect(row.querySelector('.gg-settings-row-value')).toBeNull();
});
