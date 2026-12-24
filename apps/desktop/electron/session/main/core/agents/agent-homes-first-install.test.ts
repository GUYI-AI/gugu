import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  cn: false, root: '', oldSessions: false, rootMoved: false, unresolvable: '', unreadableSource: '', kv: new Map<string, unknown>(), markers: new Map<string, unknown>(),
  missingProviders: new Set<string>(), checkSpace: vi.fn(), planHistory: vi.fn(), append: vi.fn(), recorded: [] as string[],
  importHome: vi.fn(), reference: vi.fn(), signedIn: vi.fn(), diff: vi.fn(), reimport: vi.fn(), probe: vi.fn(), report: vi.fn(), prepare: undefined as undefined | ((id: string) => Promise<void>),
}));
vi.mock('@gugu/core/shared/region', () => ({ get CN_BUILD() { return state.cn; } }));
vi.mock('@gugu/session-plugins/agents', () => ({
  pluginRegistry: {
    getAll: () => ['codex', 'claude'].map((id) => ({ metadata: { id, name: id }, capabilities: { sessionBundle: { configRoot: {} } } })),
    get: () => ({ capabilities: { sessionBundle: { configRoot: {} } } }),
  },
}));
vi.mock('@gugu/session-core/agents/plugins/helpers', () => ({
  localOsErrorFields: () => ({}),
  AgentHomeSpaceError: class extends Error {}, AgentHomeMigrationFailure: class extends Error {},
  AGENT_HISTORY_LIMIT: 4 * 1024 ** 3,
  resolveAgentHome: ({ providerId }: { providerId: string }) => {
    if (providerId === state.unresolvable) throw new Error('no profile folder for this account');
    return {
    providerId,
    get userConfigRoot() {
      if (providerId === state.unreadableSource) throw new Error('synthetic delayed profile failure');
      return join(state.root, '.' + providerId);
    },
    configRoot: join(state.root, 'managed', providerId),
    legacyUserConfigRoot: state.rootMoved ? join(state.root, 'userprofile', '.' + providerId) : join(state.root, '.' + providerId),
    ...(providerId === 'kimi' ? { signIn: { link: ['credentials/'] } } : {}),
    importGroups: [{ id: 'settings', paths: ['config'] }],
    historySession: (path: string) => ({ id: path.split('/')[0], primary: path.endsWith('record.jsonl') }),
    };
  },
  readAgentHomeMarker: async ({ providerId }: { providerId: string }) => state.markers.get(providerId) ?? null,
  scanAgentHome: async ({ providerId }: { providerId: string }) => ({
    marker: state.markers.get(providerId) ?? null, sourceUpdated: false,
    groups: [{ id: 'settings', count: 1 }], issues: [], mcpSecrets: [], projectMcpCount: 0,
  }),
  importAgentHome: state.importHome, referenceSignIn: state.reference, hasReferableSignIn: async (home: { signIn?: unknown }) => Boolean(home.signIn), diffAgentHome: state.diff, reimportAgentHome: state.reimport,
  planAgentHomeHistory: state.planHistory, appendAgentHomeHistory: state.append,
  checkAgentHomeImportSpace: state.checkSpace,
}));
vi.mock('@main/app/app-scope', () => ({ appScope: { add: vi.fn() } }));
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({
  limit: () => ({ all: () => state.oldSessions ? [{ id: 'old' }] : [] }),
  all: () => state.recorded.map((id) => ({ id })),
}) }) }) } }));
vi.mock('./managed-codex-history', () => ({ prepareManagedCodexHistory: vi.fn(async () => {}) }));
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
vi.mock('./harness-connections', () => ({ migrateOwnedHarnessAccounts: vi.fn(), codexTerminalSignedIn: state.signedIn }));
vi.mock('./agent-home', () => ({ setAgentHomeUpgradePreparation: (prepare: typeof state.prepare) => { state.prepare = prepare; } }));
vi.mock('../../../../foundation/error-summary-reporting-host', () => ({ reportAgentHomeMigrationFailure: state.report }));
vi.mock('./codex-native-history', () => ({
  startNativeCodexHistoryRelocation: vi.fn(),
  nativeCodexHistoryCounts: async () => undefined,
  nativeCodexHistoryPreparation: () => undefined,
}));

beforeEach(async () => {
  vi.resetModules(); state.cn = false; state.kv.clear(); state.markers.clear(); state.oldSessions = false; state.rootMoved = false; state.unresolvable = ''; state.unreadableSource = ''; vi.clearAllMocks();
  state.missingProviders.clear(); state.recorded = [];
  state.planHistory.mockResolvedValue({ paths: [], issues: [], skipped: [], sessions: 0, sessionBytes: 0 });
  state.probe.mockResolvedValue(undefined); state.signedIn.mockResolvedValue(true); state.checkSpace.mockResolvedValue(undefined);
  state.root = await mkdtemp(join(tmpdir(), 'gugu-first-install-'));
  state.importHome.mockImplementation(async ({ providerId }) => {
    const marker = { migratedFrom: 'shared', importedAt: 'fixture', files: {}, groups: ['settings'] };
    state.markers.set(providerId, marker);
    return { marker, issues: [] };
  });
});
afterEach(async () => { await rm(state.root, { recursive: true, force: true }); });

it('scans every never-imported home on a new installation without probing a CLI or copying anything', async () => {
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  const rows = await api.scanAgentHomes(undefined, false, true);
  expect(rows.map(({ providerId, needsImport, migration }) => ({ providerId, needsImport, migration }))).toEqual([
    { providerId: 'codex', needsImport: true, migration: false },
    { providerId: 'claude', needsImport: true, migration: false },
  ]);
  expect(state.probe).not.toHaveBeenCalled();
  expect(state.importHome).not.toHaveBeenCalled();
});

it.each(['first install', 'explicit scan'])('defers a late native-root failure per provider during %s', async (mode) => {
  for (const id of ['codex', 'claude']) {
    await mkdir(join(state.root, '.' + id));
    await writeFile(join(state.root, '.' + id, 'settings.json'), '{}');
  }
  const api = await import('./agent-homes');
  const scan = mode === 'first install'
    ? () => api.scanAgentHomes(undefined, false, true)
    : () => api.scanAgentHomes(['codex', 'claude']);
  if (mode === 'first install') api.initializeAgentHomeUpgrade(false);
  state.unreadableSource = 'codex';
  await expect(scan()).resolves.toMatchObject([{ providerId: 'claude' }]);
  expect(state.report).toHaveBeenCalledWith(expect.any(Error), 'inventory');
  expect(state.importHome).not.toHaveBeenCalled();
  expect(state.markers.has('codex')).toBe(false);
  expect(state.kv.get('carriedFromHarnessHome')).toBeUndefined();
  state.unreadableSource = '';
  expect((await scan()).map(({ providerId }) => providerId)).toEqual(['codex', 'claude']);
});

it('still admits the other provider when a lazy root fails in shared import planning', async () => {
  state.kv.set('inventory', { codex: true, claude: true });
  state.unreadableSource = 'codex';
  state.checkSpace.mockImplementation(async (entries: readonly { home: { userConfigRoot: string } }[]) => {
    for (const { home } of entries) void home.userConfigRoot;
  });
  const importHome = state.importHome.getMockImplementation()!;
  state.importHome.mockImplementation((home: { userConfigRoot: string }, options: unknown) => {
    void home.userConfigRoot;
    return importHome(home, options);
  });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await Promise.all([state.prepare!('claude'), state.prepare!('codex')]);
  expect(state.importHome.mock.calls.some(([home]) => home.providerId === 'claude')).toBe(true);
  expect(state.markers.has('codex')).toBe(false);
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['claude']);
});

it('still offers unhandled records after restarting a fresh profile with a saved empty inventory', async () => {
  let api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  await api.scanAgentHomes(undefined, false, true);
  expect(state.kv.get('inventory')).toEqual({ codex: false, claude: false });
  vi.resetModules();
  api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  expect((await api.scanAgentHomes(undefined, false, true)).map(({ providerId }) => providerId)).toEqual(['codex', 'claude']);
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

it('imports nothing on an upgrade of the China build, and still carries Gugu\'s own chats', async () => {
  state.cn = true;
  state.kv.set('inventory', { codex: true, claude: true });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex'); await state.prepare!('claude');
  expect(state.importHome).not.toHaveBeenCalled();
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['codex', 'claude']);
  expect(state.report).not.toHaveBeenCalled();
});

it('treats an old task database as an upgrade even without the earlier profile record', async () => {
  state.oldSessions = true;
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  await state.prepare!('codex'); await state.prepare!('claude');
  expect(state.importHome).toHaveBeenCalledTimes(2);
  expect(await api.scanAgentHomes(undefined, false, true)).toEqual([]);
});

it('does not offer a home the person has already imported', async () => {
  state.markers.set('codex', { importedAt: 'fixture' });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  expect((await api.scanAgentHomes(undefined, false, true)).map(({ providerId }) => providerId)).toEqual(['claude']);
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

it('carries Gugu\'s own chats once, by their recorded ids, after an import that brings no history', async () => {
  state.kv.set('inventory', { codex: false, claude: true });
  state.recorded = ['Thread-A'];
  state.planHistory.mockResolvedValue({ paths: ['thread-a/record.jsonl'], issues: [], skipped: [], sessions: 1, sessionBytes: 5 });
  state.append.mockResolvedValue({ added: ['thread-a/record.jsonl'], preserved: [], extended: [] });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude');
  expect(state.importHome).toHaveBeenCalledTimes(1);
  expect(state.importHome.mock.calls[0]![1]).not.toHaveProperty('historyPaths');
  const selection = state.planHistory.mock.calls[0]![2] as { sessionIds: { has(id: string): boolean }; includeShared: boolean };
  expect(selection.includeShared).toBe(false);
  expect([selection.sessionIds.has('thread-a'), selection.sessionIds.has('person-own')]).toEqual([true, false]);
  expect(state.append).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'claude' }), ['thread-a/record.jsonl'], expect.objectContaining({ extend: true }));
  // A harness outside the upgrade plan is carried too (it ran in the person's root before); each only once.
  await state.prepare!('codex');
  expect(state.importHome).toHaveBeenCalledTimes(1);
  expect(state.append).toHaveBeenCalledTimes(2);
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['claude', 'codex']);
  vi.resetModules();
  const restarted = await import('./agent-homes');
  restarted.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude');
  expect(state.append).toHaveBeenCalledTimes(2);
});

it('keeps a carry recorded under the old key where the person\'s root did not move', async () => {
  state.kv.set('inventory', { codex: false, claude: false });
  state.kv.set('carried', ['codex']);
  state.recorded = ['Thread-A'];
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex');
  expect(state.append).not.toHaveBeenCalled();
});

it('carries again for a profile recorded under the old key, whose carry looked in USERPROFILE', async () => {
  state.rootMoved = true;
  state.kv.set('inventory', { codex: false, claude: false });
  state.kv.set('carried', ['codex']);
  state.recorded = ['Thread-A'];
  state.planHistory.mockResolvedValue({ paths: ['thread-a/record.jsonl'], issues: [], skipped: [], sessions: 1, sessionBytes: 5 });
  state.append.mockResolvedValue({ added: ['thread-a/record.jsonl'], preserved: [], extended: [] });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex');
  expect(state.append).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'codex' }), ['thread-a/record.jsonl'], expect.objectContaining({ extend: true }));
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['codex']);
});

it('does not record a carry that could not read part of the person\'s history', async () => {
  state.kv.set('inventory', { codex: false, claude: false });
  state.recorded = ['Thread-A'];
  state.planHistory.mockResolvedValue({ paths: ['thread-a/record.jsonl'], issues: [{ path: 'sessions/2026', reason: 'unreadable' }], skipped: [], sessions: 1, sessionBytes: 5 });
  state.append.mockResolvedValue({ added: ['thread-a/record.jsonl'], preserved: [], extended: [] });
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('codex');
  expect(state.append).toHaveBeenCalledTimes(1);
  expect(state.kv.get('carriedFromHarnessHome')).toBeUndefined();
  expect(state.report).toHaveBeenCalled();
});

it('goes on past a harness whose person\'s root cannot be resolved, and reports it', async () => {
  state.unresolvable = 'codex';
  state.kv.set('inventory', { codex: false, claude: false });
  const api = await import('./agent-homes');
  expect(() => api.initializeAgentHomeUpgrade(true)).not.toThrow();
  expect(state.report).toHaveBeenCalledWith(expect.any(Error), 'inventory');
  await state.prepare!('claude');
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['claude']);
  await expect(state.prepare!('codex')).rejects.toThrow('no profile folder');
  expect(state.kv.get('carriedFromHarnessHome')).toEqual(['claude']);
});

it('still carries Gugu\'s chats when the upgrade import fails, and reports the import failure', async () => {
  state.kv.set('inventory', { codex: false, claude: true });
  state.recorded = ['thread-a'];
  state.planHistory.mockResolvedValue({ paths: ['thread-a/record.jsonl'], issues: [], skipped: [], sessions: 1, sessionBytes: 5 });
  state.append.mockResolvedValue({ added: ['thread-a/record.jsonl'], preserved: [], extended: [] });
  state.importHome.mockRejectedValue(new Error('import failed'));
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(true);
  await state.prepare!('claude');
  expect(state.append).toHaveBeenCalledTimes(1);
  expect(state.report).toHaveBeenCalled();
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

it('says at first run which agents the terminal is signed in to, and one unreadable sign-in hides no row', async () => {
  for (const id of ['codex', 'claude']) {
    await mkdir(join(state.root, '.' + id));
    await writeFile(join(state.root, '.' + id, 'settings.json'), '{}');
  }
  state.signedIn.mockRejectedValue(new Error('damaged auth.json'));
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  expect((await api.scanAgentHomes(undefined, false, true)).map(({ providerId, signedIn }) => [providerId, signedIn]))
    .toEqual([['codex', false], ['claude', false]]);
});

it('records the first-run answer, and a file sign-in that could not be linked becomes a separate one', async () => {
  const api = await import('./agent-homes');
  api.initializeAgentHomeUpgrade(false);
  await api.importHarnessHome('claude', ['settings'], false, false, 'terminal');
  expect(state.importHome.mock.lastCall?.[1]).toMatchObject({ signInSource: 'terminal' });
  expect(state.importHome.mock.lastCall?.[1]).not.toHaveProperty('afterCommit');
  await api.importHarnessHome('kimi', ['settings'], false, false, 'terminal');
  const { afterCommit } = state.importHome.mock.lastCall![1] as { afterCommit: () => Promise<unknown> };
  state.reference.mockResolvedValueOnce('reference');
  expect(await afterCommit()).toEqual({ signInSource: 'terminal' });
  state.reference.mockRejectedValueOnce(Object.assign(new Error('no link right'), { code: 'EPERM' }));
  expect(await afterCommit()).toEqual({ signInSource: 'gugu' });
});

it('refuses to import or re-import configuration in the China build, the server command included', async () => {
  state.cn = true;
  const api = await import('./agent-homes');
  await expect(api.importHarnessHome('codex', ['settings'])).rejects.toThrow('does not import');
  await expect(api.importHarnessHome('codex', [], true)).rejects.toThrow('does not import');
  await expect(api.reimportHarnessHome('codex', [])).rejects.toThrow('does not import');
  const cli = await import('./agent-home-cli-import');
  await expect(cli.reimportTerminalAgentHome({} as never, ['settings'])).rejects.toThrow('does not import');
  expect(state.importHome).not.toHaveBeenCalled();
});
