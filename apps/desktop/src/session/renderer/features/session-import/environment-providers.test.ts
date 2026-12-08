import { beforeEach, expect, it, vi } from 'vitest';
import type { ImportProvider } from '@/components/settings/data-import/import-providers';
import { outsideEnvironmentProviders, withCodexTaskImport } from '@/components/settings/data-import/environment-import-providers';
import { categoryHistoryReading, currentCategoryResults, groupCategories, groupImportProviders, syncCategoryEnabled } from '@/components/settings/data-import/environment-import-view';

const calls = vi.hoisted(() => ({ scan: vi.fn(), run: vi.fn(), cancel: vi.fn(), scanSessions: vi.fn(), sessions: vi.fn(), cancelSessions: vi.fn(), preparation: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: () => ({ sessionImport: {
  scanEnvironmentImport: calls.scan, importEnvironmentCategory: calls.run, cancelEnvironmentImport: calls.cancel,
  scanCodexTasks: calls.scanSessions, importCodexTasks: calls.sessions, cancelCodexTaskImport: calls.cancelSessions, codexTaskImportProgress: calls.preparation,
} }) }));
beforeEach(() => {
  vi.clearAllMocks();
  calls.cancel.mockResolvedValue(undefined); calls.cancelSessions.mockResolvedValue(undefined);
});
const item = (id: string, status = 'ready') => ({ localSourceId: id, fingerprint: 'revision-' + id, name: id, status });
const progress = () => vi.fn();

it('freezes IDs and fingerprints when queued, even if another scan finishes later', async () => {
  const provider = outsideEnvironmentProviders.find(p => p.id === 'workbuddy:skills')!;
  calls.scan.mockResolvedValueOnce({ count: 1, items: [item('first')] });
  await provider.scan(null);
  const queued = provider.capture!();
  calls.scan.mockResolvedValueOnce({ count: 1, items: [item('second')] });
  await provider.scan(null);
  calls.run.mockResolvedValue({ items: [item('first', 'imported')] });
  const result = await queued.importAll(null, progress(), new AbortController().signal);
  expect(calls.run.mock.calls[0]![0].selection).toEqual([{ localSourceId: 'first', fingerprint: 'revision-first' }]);
  expect(result.imported).toEqual([]);
  expect(result.entities).toEqual([{ id: 'first', title: 'first', category: 'skills' }]);
});

it('imports only ready items and retains existing, conflict and invalid counts', async () => {
  const provider = outsideEnvironmentProviders.find(p => p.id === 'workbuddy:connectors')!;
  calls.scan.mockResolvedValue({ count: 4, items: [item('ready'), item('exists', 'existing'), item('conflict', 'conflict'), item('invalid', 'skipped')] });
  await provider.scan(null);
  calls.run.mockResolvedValue({ items: [item('ready', 'imported')] });
  const result = await provider.capture!().importAll(null, progress(), new AbortController().signal);
  expect(calls.run.mock.calls[0]![0].selection).toHaveLength(1);
  expect(result).toMatchObject({ existing: 1, failed: 2, imported: [] });
});

it('cancels only the request it started', async () => {
  const provider = outsideEnvironmentProviders[0]!;
  calls.scan.mockResolvedValue({ count: 1, items: [item('one')] });
  await provider.scan(null);
  let finish!: (value: { items: unknown[] }) => void;
  calls.run.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const controller = new AbortController();
  const running = provider.capture!().importAll(null, progress(), controller.signal);
  controller.abort();
  expect(calls.cancel).toHaveBeenCalledWith(calls.run.mock.calls[0]![0].requestId);
  finish({ items: [] }); await running;
});

it('does not start an aborted import or route environment files to a remote host', async () => {
  const provider = outsideEnvironmentProviders[0]!;
  const controller = new AbortController(); controller.abort();
  await expect(provider.importAll(null, progress(), controller.signal)).rejects.toThrow();
  expect(await provider.scan('another-machine')).toBeNull();
  expect(calls.run).not.toHaveBeenCalled();
});

it('automatic snapshots exclude previously attempted IDs, including changed revisions', async () => {
  const provider = outsideEnvironmentProviders[0]!;
  calls.scan.mockResolvedValue({ count: 2, items: [item('known'), item('new')] });
  await provider.scan(null);
  calls.run.mockResolvedValue({ items: [item('new', 'imported')] });
  await provider.capture!({ known: 'older-revision' }).importAll(null, progress(), new AbortController().signal);
  expect(calls.run.mock.calls[0]![0].selection.map((entry: { localSourceId: string }) => entry.localSourceId)).toEqual(['new']);
});

function transcript(): ImportProvider {
  return { id: 'codex', label: 'Codex', iconId: 'codex', scan: vi.fn().mockResolvedValue({ count: 7, pending: false }),
    importAll: vi.fn().mockResolvedValue({ imported: [], existing: 0, failed: 0 }) };
}
it('uses the existing native task importer locally and preserves remote transcript imports', async () => {
  const previous = transcript(); const provider = withCodexTaskImport(previous);
  calls.scanSessions.mockResolvedValue({ status: 'ready', rows: [{ id: 'native', revision: 'r1', title: 'Resume me' }], blocked: [] });
  calls.sessions.mockResolvedValue({ items: [{ id: 'native', status: 'imported', projectId: 'p', sessionId: 's' }] });
  expect(await provider.scan(null)).toEqual({ count: 1, pending: false });
  const result = await provider.capture!().importAll(null, progress(), new AbortController().signal);
  expect(calls.sessions).toHaveBeenCalledWith([{ id: 'native', revision: 'r1' }], undefined);
  expect(result.imported).toEqual([{ title: 'Resume me', projectId: 'p', sessionId: 's' }]);
  // The group the person picked before importing goes with the rows.
  await provider.capture!().importAll(null, progress(), new AbortController().signal, { chatId: 'chat-imports', asTask: false });
  expect(calls.sessions).toHaveBeenLastCalledWith([{ id: 'native', revision: 'r1' }], { chatId: 'chat-imports', asTask: false });
  await provider.scan('remote'); await provider.importAll('remote', progress(), new AbortController().signal);
  expect(previous.scan).toHaveBeenCalledWith('remote'); expect(previous.importAll).toHaveBeenCalledOnce();
});

it('an unsupported or unexplained native failure remains a read failure', async () => {
  calls.scanSessions.mockResolvedValue({ status: 'unavailable', rows: [], blocked: [] });
  await expect(withCodexTaskImport(transcript()).scan(null)).rejects.toThrow();
});

it('groups one app’s categories once without merging unrelated read-only history sources', () => {
  const sessions = withCodexTaskImport(transcript());
  const providers = [sessions, { ...transcript(), id: 'codex:configuration', sourceId: 'codex', category: 'configuration' as const },
    { ...transcript(), id: 'cursor', label: 'Cursor' }];
  const groups = groupImportProviders(providers);
  expect(groups.map(group => [group.id, group.providers.length])).toEqual([['codex', 2], ['cursor', 1]]);
  expect(groupCategories(groups[0]!.providers)).toEqual(['tasks', 'configuration']);
});

it('keeps legacy automatic scope limited to tasks and honors an explicitly empty or selected scope', () => {
  expect(syncCategoryEnabled(undefined, 'tasks')).toBe(true);
  expect(syncCategoryEnabled(undefined, 'skills')).toBe(false);
  expect(syncCategoryEnabled([], 'tasks')).toBe(false);
  expect(syncCategoryEnabled(['skills'], 'skills')).toBe(true);
  expect(syncCategoryEnabled(['skills'], 'configuration')).toBe(false);
});

it('forwards actual history preparation and stops its poll after completion', async () => {
  vi.useFakeTimers();
  try {
    const provider = withCodexTaskImport(transcript());
    calls.scanSessions.mockResolvedValue({ status: 'ready', rows: [{ id: 'native', revision: 'r1', title: 'Task' }], blocked: [] });
    calls.preparation.mockResolvedValue({ phase: 'history', startedAt: 123 });
    let finish!: (value: { items: unknown[] }) => void;
    calls.sessions.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await provider.scan(null);
    const report = progress(); const running = provider.capture!().importAll(null, report, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect(report).toHaveBeenCalledWith(0, 1, { phase: 'history', startedAt: 123 });
    finish({ items: [] }); await running;
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});


const completedHistory = { providerId: 'codex:skills', finishedAt: 2, items: [
  { id: 'skill', title: 'Skill', category: 'skills' as const, status: 'imported' as const },
] }

it.each(['unknown', 'error'] as const)('keeps %s history visibly unread while retaining current completed imports', state => {
  const read = categoryHistoryReading([completedHistory], { state }, 'owner')
  expect(read.state).toBe(state)
  expect(read.items).toEqual([completedHistory])
})

it.each(['unknown', 'error'] as const)('keeps the history placeholder for %s even without current imports', state => {
  const read = categoryHistoryReading([], { state }, 'owner')
  expect(read.state).not.toBe('value')
  expect(read.items).toEqual([])
})

it('only treats a read owner without category results as a confirmed empty history', () => {
  const read = categoryHistoryReading([], { state: 'value', value: { owners: { owner: { automatic: false, sources: [] } } } }, 'owner')
  expect(read).toEqual({ state: 'value', items: [] })
  expect(categoryHistoryReading([], { state: 'value', value: { owners: {} } }, 'owner')).toEqual(read)
})

it('merges history when a background read recovers and shows one current result per category', () => {
  const earlier = { ...completedHistory, finishedAt: 1 }
  const configuration = { providerId: 'codex:configuration', finishedAt: 0, items: [{ id: 'config.toml', title: 'config.toml', category: 'configuration' as const, status: 'imported' as const }] }
  const read = categoryHistoryReading([completedHistory], { state: 'value', value: { owners: { owner: {
    automatic: false, sources: [], categoryResults: [completedHistory, earlier, configuration],
  } } } }, 'owner')
  expect(read.state).toBe('value')
  expect(read.items).toEqual([completedHistory, configuration])
})

it('keeps no result for an import that found everything already here, and drops such runs already stored', () => {
  const nothingNew = { providerId: 'codex:skills', finishedAt: 3, items: [{ ...completedHistory.items[0]!, status: 'existing' as const }] }
  // Repeating an import that brings nothing new leaves the category's result as it was.
  expect(currentCategoryResults([nothingNew, completedHistory])).toEqual([completedHistory])
  expect(currentCategoryResults([nothingNew])).toEqual([])
  const read = categoryHistoryReading([nothingNew], { state: 'value', value: { owners: { owner: {
    automatic: false, sources: [], categoryResults: [{ ...nothingNew, finishedAt: 2.5 }, completedHistory],
  } } } }, 'owner')
  expect(read.items).toEqual([completedHistory])
})

it('counts a genuinely absent Codex index as zero without starting an import', async () => {
  calls.scanSessions.mockResolvedValue({ status: 'unavailable', reason: 'missing-index', rows: [], blocked: [] });
  const provider = withCodexTaskImport(transcript());
  expect(await provider.scan(null)).toEqual({ count: 0, pending: false });
  expect(calls.sessions).not.toHaveBeenCalled();
  calls.scanSessions.mockResolvedValue({ status: 'unavailable', reason: 'unsupported-index', rows: [], blocked: [] });
  await expect(provider.scan(null)).rejects.toThrow(/^codex-import-index-unreadable:$/);
  expect(calls.sessions).not.toHaveBeenCalled();
});

it('Grok Bot and WorkBuddy offer only skills and connectors, read from their own source, and say a refused file', async () => {
  expect(outsideEnvironmentProviders.map(p => p.id)).toEqual(['grok-bot:skills', 'grok-bot:connectors', 'workbuddy:skills', 'workbuddy:connectors']);
  expect(groupImportProviders(outsideEnvironmentProviders).map(group => group.label)).toEqual(['Grok Bot', 'WorkBuddy']);
  const grok = outsideEnvironmentProviders.find(p => p.id === 'grok-bot:skills')!;
  expect(grok.exportMessage).toContain('grok-bot-export');
  expect(grok.supportsAutomaticSync).toBe(false);

  calls.scan.mockResolvedValueOnce({ count: 0, items: [], absent: true });
  expect(await grok.scan(null)).toBeNull();
  expect(calls.scan).toHaveBeenLastCalledWith('skills', 'grok-bot');

  calls.scan.mockResolvedValueOnce({ count: 1, items: [item('one'), { ...item('bad', 'skipped'), reason: 'grok-export-credentials:grok-bot-export-x.json' }] });
  expect(await grok.scan(null)).toEqual({ count: 1, pending: false, warning: 'grok-export-credentials:grok-bot-export-x.json' });
  calls.run.mockResolvedValue({ items: [item('one', 'imported')] });
  await grok.capture!().importAll(null, progress(), new AbortController().signal);
  expect(calls.run.mock.calls[0]![0]).toMatchObject({ source: 'grok-bot', category: 'skills' });
  expect(outsideEnvironmentProviders.find(p => p.id === 'workbuddy:connectors')!.doneNoteKey).toBe('settings.dataImport.connectorGuideSaved');
});
