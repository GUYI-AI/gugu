import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  scan: vi.fn(), verify: vi.fn(), append: vi.fn(), plan: vi.fn(), prepare: vi.fn(), bind: vi.fn(),
  journal: vi.fn(), ensure: vi.fn(), root: vi.fn(), write: vi.fn(), existing: vi.fn(), plugin: vi.fn(), home: vi.fn(), warn: vi.fn(),
}));
const region = vi.hoisted(() => ({ cn: false }));
vi.mock('@gugu/core/shared/region', () => ({ get CN_BUILD() { return region.cn; } }));
vi.mock('./codex-task-process', () => ({ readCodexTasks: mocks.scan, verifyCodexTaskFiles: mocks.verify }));
vi.mock('./bind-local-session', () => ({ bindLocalSession: mocks.bind }));
vi.mock('@gugu/session-plugins/agents', () => ({ pluginRegistry: { get: mocks.plugin } }));
vi.mock('@gugu/session-core/agents/plugins/helpers', () => ({
  resolveAgentHome: mocks.home,
  ensureAgentHome: mocks.ensure, planAgentHomeHistory: mocks.plan, appendAgentHomeHistory: mocks.append,
}));
vi.mock('@main/core/agents/agent-home', () => ({ resolveAgentHomeRoot: mocks.root }));
vi.mock('@main/core/agents/managed-codex-history', () => ({ prepareManagedCodexHistory: mocks.prepare }));
vi.mock('@main/utils/userEnv', () => ({ loginShellEnv: () => ({}) }));
vi.mock('@main/app/app-scope', () => ({ appScope: { add: vi.fn() } }));
vi.mock('@main/db/kv', () => ({ KV: class { setOrThrow = mocks.write; getAll = mocks.journal; } }));
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: () => ({ limit: mocks.existing, then: (...done: Parameters<Promise<unknown>['then']>) => mocks.existing().then(...done) }) }) }) } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: mocks.warn } }));
import { importCodexSession, importCodexTasks, cancelCodexTaskImport, scanCodexTaskImport } from './codex-tasks';

const row = { id: 'one', title: 'Task', cwd: '/project', relativePath: 'sessions/one.jsonl', updatedAt: 1, sizeBytes: 100, revision: 'r1',
  files: [{ relativePath: 'sessions/one.jsonl', nativeId: 'one', cwd: '/project', sizeBytes: 100, historyBase: null }] };
beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.plugin.mockReturnValue({ capabilities: { sessionBundle: { configRoot: {} } } });
  mocks.home.mockReturnValue({ userConfigRoot: '/source', configRoot: '/managed', historySession: (path: string) => ({ id: path.includes('two') ? 'two' : 'one', primary: true }) });
  mocks.scan.mockResolvedValue({ status: 'ready', indexed: 1, missing: 0, invalid: 0, blocked: [], rows: [row] });
  mocks.verify.mockImplementation(async (_root, rows) => ({
    conflicts: [], selected: Object.fromEntries(rows.map((item: typeof row) => [item.id, item.files])),
  }));
  mocks.append.mockImplementation(async (_home, _paths, options) => options.validate('/staged'));
  mocks.existing.mockResolvedValue([]);
  mocks.journal.mockResolvedValue({});
  mocks.plan.mockImplementation(async home => ({ paths: home.userConfigRoot === '/managed' ? [] : [row.relativePath], issues: [] }));
  mocks.bind.mockResolvedValue({ sessionId: 'task', projectId: 'project', alreadyImported: false });
});

it('uses a stable code when the provider or home is unavailable', () => {
  mocks.plugin.mockReturnValue(undefined);
  expect(() => scanCodexTaskImport()).toThrow('codex-import-unavailable:');
  mocks.plugin.mockReturnValue({ capabilities: { sessionBundle: { configRoot: {} } } });
  mocks.home.mockReturnValue(undefined);
  expect(() => scanCodexTaskImport()).toThrow('codex-import-unavailable:');
});

it('offers only sessions Gugu does not have yet, and does not report an imported one as blocked', async () => {
  const blocked = [{ id: 'gone', title: 'Gone', reason: 'missing-original' }, { id: 'bound', title: 'Bound', reason: 'missing-original' }];
  mocks.scan.mockImplementation(async root => root === '/managed'
    ? { status: 'ready', blocked: [], rows: [row, { ...row, id: 'bound' }] }
    : { status: 'ready', rows: [row, { ...row, id: 'two' }], blocked });
  mocks.existing.mockResolvedValue([{ id: 'one', sessionId: 's1' }, { id: 'bound', sessionId: 's2' }]);
  mocks.journal.mockResolvedValue({
    one: { state: 'bound', sessionId: 's1', path: row.relativePath, revision: row.revision, files: row.files },
    bound: { state: 'bound', sessionId: 's2', path: 'sessions/bound.jsonl', revision: 'r2' },
  });
  const scan = await scanCodexTaskImport();
  expect(scan.rows.map(({ id }) => id)).toEqual(['two']);
  expect(scan.blocked.map(({ id }) => id)).toEqual(['gone']);
});

it('rejects invalid selections and an unavailable index with codes', async () => {
  await expect(importCodexTasks(null as never)).rejects.toThrow('codex-import-selection-required:');
  mocks.scan.mockResolvedValue({ status: 'unavailable', rows: [] });
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-index-unreadable:');
});

it('does not replace the active import when a second request arrives', async () => {
  let release!: () => void;
  mocks.root.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  const active = importCodexTasks([{ id: 'one', revision: 'r1' }]);
  try {
    await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-busy:');
  } finally { release(); }
  await active;
});

it('reports changes before copying and during validation with distinct codes', async () => {
  mocks.plan.mockResolvedValueOnce({ paths: [], issues: ['changed'] });
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-source-changed:');
  mocks.append.mockImplementationOnce(async (_home, _paths, options) => {
    mocks.scan.mockResolvedValueOnce({ status: 'ready', rows: [{ ...row, revision: 'r2' }] });
    return options.validate('/staged');
  });
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-copy-changed:');
  expect(mocks.bind).not.toHaveBeenCalled();
});

it('keeps the failed task filename in the result and the original error and path in the log', async () => {
  const error = new Error('EACCES /private/project');
  mocks.bind.mockRejectedValueOnce(error);
  const result = await importCodexTasks([{ id: 'one', revision: 'r1' }]);
  expect(result.items).toEqual([{ id: 'one', status: 'failed', message: 'codex-import-task-failed:one.jsonl' }]);
  expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error, filePath: '/managed/sessions/one.jsonl', sourceRoot: '/source' }));
});

it('logs unexpected host errors and returns a coded failure without their path', async () => {
  const error = new Error('EACCES /private/source');
  mocks.verify.mockRejectedValueOnce(error);
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow(/^codex-import-task-failed:$/);
  expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), { error, sourceRoot: '/source' });
});

it('preserves a known project failure so settings can show its localized reason', async () => {
  mocks.bind.mockRejectedValueOnce(new Error('project-not-git:work'));
  expect((await importCodexTasks([{ id: 'one', revision: 'r1' }])).items).toEqual([
    { id: 'one', status: 'failed', message: 'project-not-git:work' },
  ]);
});

it('plans, stages, verifies the native managed path, then binds a resumable chat task', async () => {
  mocks.append.mockImplementation(async (_home, _paths, options) => options.validate('/staged'));
  const result = await importCodexTasks([{ id: 'one', revision: 'r1' }]);
  expect(result.items).toEqual([{ id: 'one', status: 'imported', projectId: 'project', sessionId: 'task' }]);
  expect(mocks.plan).toHaveBeenCalledWith(expect.objectContaining({ upgradeHistory: ['sessions/one.jsonl'] }), Number.MAX_SAFE_INTEGER,
    { sessionIds: new Set(['one']), includeShared: false });
  expect(mocks.verify.mock.calls.map(args => args[0])).toEqual(['/staged', '/managed', '/managed']);
  expect(mocks.prepare).toHaveBeenCalledWith(expect.anything(), expect.any(AbortSignal), undefined, [{ id: 'one', path: '/managed/sessions/one.jsonl' }]);
  expect(mocks.bind).toHaveBeenCalledWith(expect.objectContaining({ sessionView: 'general', filePath: '/managed/sessions/one.jsonl' }),
    { providerSessionId: 'one', title: 'Task', cwd: '/project' }, expect.objectContaining({ row, automatic: false }));
  expect(mocks.prepare.mock.invocationCallOrder[0]).toBeLessThan(mocks.bind.mock.invocationCallOrder[0]);
});

it('does not copy stale/archived selections or tasks already bound in Gugu', async () => {
  mocks.existing.mockResolvedValue([{ id: row.id, sessionId: 'existing', projectId: 'project' }]);
  mocks.journal.mockResolvedValue({ one: { state: 'bound', sessionId: 'existing', path: row.relativePath, revision: row.revision, files: row.files } });
  const result = await importCodexTasks([{ id: 'one', revision: 'r1' }, { id: 'two', revision: 'r2' }]);
  expect(result.items).toEqual([{ id: 'one', status: 'existing', sessionId: 'existing', projectId: 'project' }, { id: 'two', status: 'missing' }]);
  expect(mocks.append).not.toHaveBeenCalled();
  expect(mocks.bind).not.toHaveBeenCalled();
  expect((await importCodexTasks([{ id: 'one', revision: 'old' }])).items).toEqual([{ id: 'one', status: 'changed' }]);
});

it('puts archived ancestor segments in the same bundle without binding them as tasks', async () => {
  const inherited = { relativePath: 'archived_sessions/base.jsonl', nativeId: 'parent', cwd: '/project', sizeBytes: 80, historyBase: null };
  const withParent = { ...row, files: [...row.files, inherited] };
  mocks.scan.mockResolvedValue({ status: 'ready', rows: [withParent] });
  mocks.plan.mockResolvedValue({ paths: ['sessions/one.jsonl', 'archived_sessions/base.jsonl'], issues: [] });
  await importCodexTasks([{ id: 'one', revision: 'r1' }]);
  expect(mocks.append.mock.calls[0][1]).toEqual(['sessions/one.jsonl', 'archived_sessions/base.jsonl']);
  expect(mocks.bind).toHaveBeenCalledOnce();
  expect(mocks.bind.mock.calls[0][1].providerSessionId).toBe('one');
});

it('never binds when native preparation or managed metadata validation fails', async () => {
  mocks.prepare.mockRejectedValueOnce(new Error('native read failed'));
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-task-failed:');
  expect(mocks.bind).not.toHaveBeenCalled();
  mocks.verify.mockRejectedValueOnce(new Error('wrong metadata'));
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('codex-import-task-failed:');
  expect(mocks.bind).not.toHaveBeenCalled();
});

it('cancels preparation and releases the operation for an idempotent retry', async () => {
  mocks.prepare.mockImplementationOnce(async (_home, signal: AbortSignal) => {
    cancelCodexTaskImport(); signal.throwIfAborted();
  });
  await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow();
  expect(mocks.bind).not.toHaveBeenCalled();
  expect((await importCodexTasks([{ id: 'one', revision: 'r1' }])).items[0].status).toBe('imported');
});

it('offers a bound task without managed history, then repairs it without creating another session', async () => {
  const existing = { sessionId: 'original', projectId: 'project' };
  mocks.existing.mockResolvedValue([{ id: row.id, ...existing }]);
  mocks.bind.mockResolvedValue({ ...existing, alreadyImported: true });
  mocks.scan.mockImplementation(async root => ({
    status: 'ready', blocked: [], rows: root === '/managed' ? [] : [row],
  }));
  expect((await scanCodexTaskImport()).rows).toEqual([row]);
  const result = await importCodexTasks([{ id: row.id, revision: row.revision }]);
  expect(mocks.append).toHaveBeenCalledOnce();
  expect(mocks.prepare.mock.invocationCallOrder[0]).toBeLessThan(mocks.bind.mock.invocationCallOrder[0]);
  expect(result.items).toEqual([{ ...existing, id: row.id, status: 'imported' }]);
});

it('imports a single preview through managed validation before binding, preserving its view and group', async () => {
  const filePath = '/source/sessions/one.jsonl';
  const preview = { providerSessionId: row.id, title: row.title, cwd: row.cwd, turnCount: 1, head: [], tail: [] };
  const request = { engine: 'codex' as const, filePath, title: 'ignored', cwd: '/ignored', providerSessionId: 'ignored', sessionView: 'code' as const, birthGroup: { chatId: 'group', asTask: false } };
  mocks.append.mockImplementation(async (_home, _paths, options) => options.validate('/staged'));
  await importCodexSession(request, preview);
  expect(mocks.scan.mock.calls[0][2]).toEqual({ id: row.id, cwd: row.cwd, title: row.title, filePath });
  expect(mocks.verify.mock.calls.map(args => args[0])).toEqual(['/staged', '/managed', '/managed']);
  expect(mocks.prepare.mock.invocationCallOrder[0]).toBeLessThan(mocks.bind.mock.invocationCallOrder[0]);
  expect(mocks.bind).toHaveBeenCalledWith(expect.objectContaining({
    providerSessionId: row.id, filePath: '/managed/sessions/one.jsonl', sessionView: 'code', birthGroup: request.birthGroup,
  }), expect.objectContaining({ cwd: row.cwd }), expect.objectContaining({ row, automatic: false }));
  mocks.prepare.mockRejectedValueOnce(new Error('thread missing'));
  await expect(importCodexSession(request, preview)).rejects.toThrow('codex-import-task-failed:');
  expect(mocks.bind).toHaveBeenCalledOnce();
});

it('hides the imported original after a provider fork only while the logged binding and managed rollout both exist', async () => {
  mocks.existing.mockResolvedValue([{ id: 'fork', sessionId: 'same', projectId: 'project' }]);
  mocks.journal.mockResolvedValue({ one: { state: 'bound', sessionId: 'same', path: row.relativePath, revision: row.revision, files: row.files } });
  const scan = { status: 'ready', blocked: [], rows: [row] };
  mocks.scan.mockImplementation(async root => root === '/managed' ? { ...scan, rows: [row, { ...row, id: 'fork' }] } : scan);
  expect((await scanCodexTaskImport()).rows).toEqual([]);
  expect((await importCodexTasks([{ id: 'one', revision: 'r1' }])).items).toEqual([
    { id: 'one', status: 'existing', sessionId: 'same', projectId: 'project' },
  ]);
  expect(mocks.append).not.toHaveBeenCalled();
  mocks.existing.mockResolvedValue([{ id: 'fork', sessionId: 'unrelated', projectId: 'project' }]);
  expect((await scanCodexTaskImport()).rows).toEqual([row]);
  mocks.existing.mockResolvedValue([{ id: 'fork', sessionId: 'same', projectId: 'project' }]);
  mocks.scan.mockImplementation(async root => root === '/managed' ? { ...scan, rows: [] } : scan);
  expect((await scanCodexTaskImport()).rows).toEqual([{ ...row, manualOnly: true }]);
});

it('imports no task in the China build', async () => {
  region.cn = true;
  try {
    await expect(importCodexTasks([{ id: 'one', revision: 'r1' }])).rejects.toThrow('does not import');
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.bind).not.toHaveBeenCalled();
  } finally { region.cn = false; }
});
