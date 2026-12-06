import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentHomeImportIssue } from '@gugu/session-core/agents/plugins/helpers';

const state = vi.hoisted(() => ({
  root: '', oldSessions: false, kv: new Map<string, unknown>(), markers: new Map<string, unknown>(),
  missingProviders: new Set<string>(), planHistory: vi.fn(), copyHistory: vi.fn(),
  importHome: vi.fn(), diff: vi.fn(), reimport: vi.fn(), probe: vi.fn(), report: vi.fn(), prepare: undefined as undefined | ((id: string) => Promise<void>),
}));
vi.mock('@gugu/session-plugins/agents', () => ({
  pluginRegistry: {
    getAll: () => ['codex', 'claude'].map((id) => ({ metadata: { id, name: id }, capabilities: { sessionBundle: { configRoot: {} } } })),
    get: () => ({ capabilities: { sessionBundle: { configRoot: {} } } }),
  },
}));
vi.mock('@gugu/session-core/agents/plugins/helpers', () => ({
  AgentHomeSpaceError: class extends Error {}, AgentHomeMigrationFailure: class extends Error {},
  AGENT_HISTORY_LIMIT: 4 * 1024 ** 3,
  resolveAgentHome: ({ providerId }: { providerId: string }) => ({
    providerId, userConfigRoot: join(state.root, '.' + providerId), configRoot: join(state.root, 'managed', providerId),
    importGroups: [{ id: 'settings', paths: ['config'] }],
    historySession: (path: string) => ({ id: path.split('/')[0], primary: path.endsWith('record.jsonl') }),
  }),
  readAgentHomeMarker: async ({ providerId }: { providerId: string }) => state.markers.get(providerId) ?? null,
  readAgentHomePending: async () => null,
  scanAgentHome: async ({ providerId }: { providerId: string }) => ({
    marker: state.markers.get(providerId) ?? null, sourceUpdated: false,
    groups: [{ id: 'settings', count: 1 }], issues: [], mcpSecrets: [], projectMcpCount: 0,
  }),
  importAgentHome: state.importHome, diffAgentHome: state.diff, reimportAgentHome: state.reimport,
  planAgentHomeHistory: state.planHistory, copyAgentHomeHistory: state.copyHistory,
  checkAgentHomeImportSpace: async () => {},
}));
vi.mock('@main/app/app-scope', () => ({ appScope: { add: vi.fn() } }));
vi.mock('@main/db/client', () => {
  const rows = () => state.oldSessions ? [{ id: 'old' }] : [];
  return { db: { select: () => ({ from: () => ({ where: () => ({ all: rows, limit: () => ({ all: rows }) }) }) }) } };
});
vi.mock('@main/db/schema', () => ({ sessions: {} }));
vi.mock('@main/db/kv', () => ({ KV: class {
  async get(key: string) { return state.kv.get(key) ?? null; }
  async setOrThrow(key: string, value: unknown) { state.kv.set(key, value); }
} }));
vi.mock('@main/core/dependencies/dependency-managers', () => ({
  ensureAgentDependenciesProbed: state.probe,
  localDependencyManager: { get: (providerId: string) => ({ status: state.missingProviders.has(providerId) ? 'missing' : 'available' }) },
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({}) }));
vi.mock('./harness-connections', () => ({ migrateOwnedHarnessAccounts: vi.fn() }));
vi.mock('./agent-home', () => ({ setAgentHomeUpgradePreparation: (prepare: typeof state.prepare) => { state.prepare = prepare; } }));
vi.mock('../../../../foundation/error-summary-reporting-host', () => ({ reportAgentHomeMigrationFailure: state.report }));
vi.mock('@gugu/session-plugins/agents/codex-history', () => ({ scanNativeRollouts: async () => [], nativeHistoryClosure: () => ({ members: new Set(), files: [] }) }));
vi.mock('./managed-codex-history', () => ({ prepareManagedCodexHistory: vi.fn() }));
vi.mock('./codex-native-history', () => ({
  startNativeCodexHistoryRelocation: vi.fn(),
  nativeCodexHistoryCounts: async () => undefined,
  nativeCodexHistoryPreparation: () => undefined,
}));

beforeEach(async () => {
  vi.resetModules(); state.kv.clear(); state.markers.clear(); state.oldSessions = false; vi.clearAllMocks();
  state.planHistory.mockResolvedValue({ paths: [], sessions: 0, bytes: 0, sessionBytes: 0, skipped: [], issues: [] });
  state.copyHistory.mockResolvedValue([]);
  state.missingProviders.clear();
  state.planHistory.mockResolvedValue({ paths: [], issues: [], skipped: [], sessions: 0, sessionBytes: 0 });
  state.probe.mockResolvedValue(undefined);
  state.root = await mkdtemp(join(tmpdir(), 'gugu-first-install-'));
  state.importHome.mockImplementation(async ({ providerId }) => {
    const marker = { migratedFrom: 'shared', importedAt: 'fixture', files: {}, groups: ['settings'] };
    state.markers.set(providerId, marker);
    return { marker, issues: [] };
  });
});
afterEach(async () => { await rm(state.root, { recursive: true, force: true }); });

it('detects native records on a new installation without probing a CLI or copying anything', async () => {
  await mkdir(join(state.root, '.codex'));
  await writeFile(join(state.root, '.codex', 'config.toml'), 'model = "fixture"\n');
  await mkdir(join(state.root, '.claude'));
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  const rows = await api.scanAgentHomes(undefined, false, true);
  expect(rows.map(({ providerId, needsImport, migration }) => ({ providerId, needsImport, migration }))).toEqual([
    { providerId: 'codex', needsImport: true, migration: false },
  ]);
  expect(state.probe).not.toHaveBeenCalled();
  expect(state.importHome).not.toHaveBeenCalled();
});

it('still offers unhandled records after restarting a fresh profile with a saved empty inventory', async () => {
  await mkdir(join(state.root, '.codex'));
  await writeFile(join(state.root, '.codex', 'config.toml'), 'fixture');
  let api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  await api.scanAgentHomes(undefined, false, true);
  expect(state.kv.get('inventory')).toEqual({ codex: false, claude: false });
  vi.resetModules();
  api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  expect((await api.scanAgentHomes(undefined, false, true)).map(({ providerId }) => providerId)).toEqual(['codex']);
  expect(state.importHome).not.toHaveBeenCalled();
});

it('leaves upgrade automatic imports in place and never offers the first-install prompt', async () => {
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex'); await state.prepare!('claude');
  expect(state.importHome).toHaveBeenCalledTimes(2);
  expect(state.report).not.toHaveBeenCalled();
  expect(await api.scanAgentHomes(undefined, false, true)).toEqual([]);
});

it('treats an old task database as an upgrade even without the earlier profile record', async () => {
  state.oldSessions = true;
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  await state.prepare!('codex'); await state.prepare!('claude');
  expect(state.importHome).toHaveBeenCalledTimes(2);
  expect(await api.scanAgentHomes(undefined, false, true)).toEqual([]);
});

it('brings over once a home that ran in the person\'s root before (no marker, Gugu chats)', async () => {
  state.kv.set('inventory', { codex: false, claude: false });
  state.oldSessions = true;
  state.markers.set('codex', { importedAt: 'fixture' });
  let api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude');
  expect(state.importHome.mock.calls.map(([home]) => home.providerId)).toEqual(['claude']);
  expect(state.kv.get('gateless')).toBe(true);
  // Once done, later chats of a home started after this version never turn it into an upgrade.
  vi.resetModules(); state.importHome.mockClear(); state.markers.clear();
  state.kv.set('inventory', { codex: false, claude: false });
  api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude');
  expect(state.importHome).not.toHaveBeenCalled();
});

it('carries Gugu chats once into a home that already has a marker, and only Gugu\'s own', async () => {
  state.kv.set('inventory', { codex: false, claude: false });
  state.oldSessions = true;
  state.markers.set('claude', { importedAt: 'fixture' });
  state.markers.set('codex', { importedAt: 'fixture' });
  state.planHistory.mockResolvedValue({ paths: ['old/record.jsonl'], sessions: 1, bytes: 1, sessionBytes: 1, skipped: [], issues: [] });
  let api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude'); await state.prepare!('codex');
  expect(state.importHome).not.toHaveBeenCalled();
  expect(state.planHistory.mock.calls[0]![2]).toMatchObject({ includeShared: false });
  expect(state.planHistory.mock.calls[0]![2].sessionIds.has('old')).toBe(true);
  expect(state.planHistory.mock.calls[0]![2].sessionIds.has('someone-else')).toBe(false);
  expect(state.copyHistory.mock.calls.map(([home, paths]) => [home.providerId, paths]).sort()).toEqual([
    ['claude', ['old/record.jsonl']], ['codex', ['old/record.jsonl']],
  ]);
  expect([...state.kv.get('carried') as string[]].sort()).toEqual(['claude', 'codex']);
  vi.resetModules(); state.copyHistory.mockClear();
  api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude'); await state.prepare!('codex');
  expect(state.copyHistory).not.toHaveBeenCalled();
});

it('does not offer missing directories or homes the person has already imported', async () => {
  await mkdir(join(state.root, '.codex'));
  await writeFile(join(state.root, '.codex', 'config.toml'), 'fixture');
  state.markers.set('codex', { importedAt: 'fixture' });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  expect(await api.scanAgentHomes(undefined, false, true)).toEqual([]);
  expect(state.importHome).not.toHaveBeenCalled();
});

it('probes only an unfiltered scan and still shows an explicitly selected missing CLI', async () => {
  state.missingProviders.add('claude');
  const api = await import('./agent-homes');
  expect((await api.scanAgentHomes()).map(({ providerId }) => providerId)).toEqual(['codex']);
  expect(await api.scanAgentHomes(['claude'])).toMatchObject([
    { providerId: 'claude', sourceReadable: true, needsImport: true, migration: false, groups: [{ id: 'settings', count: 1 }] },
  ]);
  expect(state.probe).toHaveBeenCalledTimes(1);
  expect(state.importHome).not.toHaveBeenCalled();
});

it('shows previous shared imports and skips ordinary markers in an upgraded scan', async () => {
  state.markers.set('codex', { migratedFrom: 'shared', importedAt: 'previous-import', oldSessionsSkipped: 2, terminalNeedsSignIn: true });
  state.markers.set('claude', { importedAt: 'new-install' });
  const api = await import('./agent-homes');
  expect(await api.scanAgentHomes(undefined, true)).toMatchObject([
    { providerId: 'codex', importedAt: 'previous-import', upgraded: true, oldSessionsSkipped: 2, terminalNeedsSignIn: true },
  ]);
  expect(state.probe).not.toHaveBeenCalled();
  expect(state.importHome).not.toHaveBeenCalled();
});

it('counts failed primary sessions once in an upgrade and keeps skipped history separate', async () => {
  const primary = 'selected/record.jsonl';
  const related = 'selected/notes.json';
  const skipped = 'skipped/record.jsonl';
  state.kv.set('inventory', { codex: true, claude: false });
  state.planHistory.mockResolvedValue({
    paths: [primary, related, 'kept/record.jsonl'], issues: [], skipped: [{ path: skipped }], sessions: 2, sessionBytes: 500,
  });
  let summary: unknown;
  state.importHome.mockImplementation(async (
    { providerId }: { providerId: string },
    options: { historyPaths: readonly string[]; historyIssues: readonly AgentHomeImportIssue[]; upgradeSummary: (issues: readonly AgentHomeImportIssue[]) => unknown },
  ) => {
    expect(providerId).toBe('codex');
    expect(options.historyPaths).toEqual([primary, related, 'kept/record.jsonl']);
    expect(options.historyIssues).toEqual([{ path: skipped, reason: 'historyLimit' }]);
    const issues: AgentHomeImportIssue[] = [
      ...options.historyIssues,
      { path: primary, reason: 'unreadable' },
      { path: related, reason: 'sourceChanged' },
    ];
    summary = options.upgradeSummary(issues);
    return { marker: { importedAt: 'fixture', files: {}, groups: ['settings'] }, issues };
  });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex');
  expect(summary).toMatchObject({
    oldSessionsSkipped: 1,
    historyImport: { imported: 1, skipped: 2, sessionBytes: 500, limitBytes: 4 * 1024 ** 3 },
  });
  expect(state.importHome).toHaveBeenCalledTimes(1);
  expect(state.report).not.toHaveBeenCalled();
});

it('routes an explicit repeated CLI import through revision-checked reimport instead of first-import no-op', async () => {
  state.markers.set('codex', { importedAt: 'fixture', files: {}, groups: ['settings'] });
  state.diff.mockResolvedValue({ entries: [{ id: 'config', path: 'config', group: 'settings', state: 'userChanged', revision: 'snapshot-revision' }], issues: [] });
  state.reimport.mockResolvedValue({ issues: [], imported: 1 });
  const api = await import('./agent-home-call');
  expect(await api.answerAgentHomeCall({ action: 'import', providerId: 'codex', groups: ['settings'] })).toMatchObject({ result: { providerId: 'codex', imported: 1, hasMarker: true } });
  expect(state.reimport).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'codex' }), new Set(['config']), new Map([['config', 'snapshot-revision']]));
  expect(state.importHome).not.toHaveBeenCalled();
});
