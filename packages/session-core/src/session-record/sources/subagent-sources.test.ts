import { expect, it, vi } from 'vitest';

import type { RecordEntry, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { withSubagentSources } from './subagent-sources';

function recordSource(id: string, read: (sink: SessionRecordSourceEvents) => Promise<void> = async () => {}) {
  const opened = Promise.withResolvers<void>();
  let sink: SessionRecordSourceEvents;
  const source = {
    locator: { harness: 'claude', providerSessionId: id, roots: [] },
    start: vi.fn(async (events: SessionRecordSourceEvents, _point?: SessionRecordResume) => {
      sink = events;
      opened.resolve();
      await read(events);
    }),
    stop: vi.fn(),
    catchUp: vi.fn(async () => {}),
    resumePoint: vi.fn<NonNullable<SessionRecordSource['resumePoint']>>()
      .mockResolvedValue({ data: id, fingerprint: id }),
  } satisfies SessionRecordSource;
  return {
    source, opened: opened.promise,
    publish: (...entries: RecordEntry[]) => sink.onEntries(entries),
    reset: () => sink.onReset('source_replaced'),
  };
}

function launch(id: string): RecordEntry {
  return { key: `launch:${id}`, event: {
    kind: 'subagent', toolCallId: id, subagentSessionId: id, title: id,
    status: 'in_progress', parentToolCallId: null,
  } };
}

function message(key: string, role: 'user' | 'assistant' = 'assistant'): RecordEntry {
  return { key, position: 50, at: 10, event: { kind: 'message', role, messageId: key, text: key } };
}

it('flushes initial child records in root order and then delivers live lines queued during the flush', async () => {
  const firstRead = Promise.withResolvers<void>();
  const secondRead = Promise.withResolvers<void>();
  const root = recordSource('root', async sink => sink.onEntries([launch('first'), launch('second')]));
  const first = recordSource('first', () => firstRead.promise);
  const second = recordSource('second', () => secondRead.promise);
  const combined = withSubagentSources(root.source, id => id === 'first' ? first.source : second.source, () => root.source);
  const seen: RecordEntry[] = [];
  const started = combined.start({
    onReset: vi.fn(),
    onEntries(entries) {
      seen.push(...entries);
      if (entries.some(entry => entry.key === 'second:reply')) first.publish(message('first:tail'));
    },
  });
  await Promise.all([first.opened, second.opened]);
  second.publish(message('second:reply'), { key: 'second:end', boundary: { kind: 'turn_aborted' } });
  secondRead.resolve();
  first.publish(
    message('first:question', 'user'), message('first:reply'),
    { key: 'first:failed', boundary: { kind: 'turn_failed' } },
    { key: 'first:end', boundary: { kind: 'turn_end' } },
    { key: 'nested:update', position: 75, event: {
      kind: 'subagent_update', toolCallId: 'nested', agentId: 'nested',
      subagentSessionId: 'nested', status: 'completed',
    } },
    { key: 'nested:done', event: { kind: 'subagent_done', toolCallId: 'nested', agentId: 'nested', status: 'completed' } },
  );
  firstRead.resolve();
  await started;

  expect(seen).toMatchObject([
    { key: 'launch:first' }, { key: 'launch:second' },
    { key: 'first:question', at: 10, event: { kind: 'subagent_update', status: 'in_progress', subagentSessionId: 'first' } },
    { key: 'first:reply', event: { kind: 'subagent_stream', subagentSessionId: 'first', event: { role: 'assistant' } } },
    { key: 'first:failed', event: { kind: 'subagent_update', status: 'failed' } },
    { key: 'first:end', event: { kind: 'subagent_update', status: 'completed' } },
    { key: 'nested:update', event: { kind: 'subagent_update', status: 'completed', subagentSessionId: 'nested' } },
    { key: 'second:reply', event: { kind: 'subagent_stream', subagentSessionId: 'second' } },
    { key: 'second:end', event: { kind: 'subagent_update', status: 'stopped' } },
    { key: 'first:tail', event: { kind: 'subagent_stream', subagentSessionId: 'first' } },
  ]);
  expect(seen.every(entry => entry.position === undefined)).toBe(true);

  combined.stop();
  expect(root.source.stop).toHaveBeenCalledOnce();
  expect(first.source.stop).toHaveBeenCalledOnce();
  expect(second.source.stop).toHaveBeenCalledOnce();
  first.publish(message('first:stale'));
  expect(seen).toHaveLength(10);
});

it('restores known children and reads all archive points before the source stops', async () => {
  const root = recordSource('root');
  const rootPoint = { data: { line: 31 }, fingerprint: 'root' };
  const existing = recordSource('zulu');
  const existingPoint = { data: { line: 8 }, fingerprint: 'zulu' };
  const known = recordSource('alpha');
  const runningRead = Promise.withResolvers<SessionRecordResume>();
  root.source.resumePoint.mockReturnValue(runningRead.promise);
  const rootSource = {
    ...root.source,
    startingAt: vi.fn(async () => rootPoint),
    childIdsAt: vi.fn(() => ['alpha']),
  };
  const createChild = vi.fn((id: string) => id === 'zulu' ? existing.source : known.source);
  const combined = withSubagentSources(rootSource, createChild, () => rootSource);
  const cursor = await combined.startingAt?.(30, { prior: 'state' });
  expect(cursor).toEqual({ data: { nativeChildren: 2, root: rootPoint, children: {}, known: ['alpha'] }, fingerprint: 'root' });
  await combined.start({ onEntries: vi.fn(), onReset: vi.fn() }, {
    fingerprint: 'root|zulu:zulu',
    data: { nativeChildren: 2, root: rootPoint, children: { zulu: existingPoint }, known: ['zulu', 'alpha'] },
  });
  expect(createChild.mock.calls).toEqual([['zulu'], ['alpha']]);
  expect(root.source.start).toHaveBeenCalledWith(expect.any(Object), rootPoint);
  expect(existing.source.start).toHaveBeenCalledWith(expect.any(Object), existingPoint);
  expect(known.source.start).toHaveBeenCalledWith(expect.any(Object), undefined);

  const budget = { remainingBytes: 1000 };
  const archive = combined.resumePoint?.(budget);
  expect(existing.source.resumePoint).toHaveBeenCalledWith(budget);
  expect(known.source.resumePoint).toHaveBeenCalledWith(budget);
  combined.stop();
  runningRead.resolve(rootPoint);
  expect(await archive).toEqual({
    data: { nativeChildren: 2, root: rootPoint, children: {
      alpha: { data: 'alpha', fingerprint: 'alpha' }, zulu: { data: 'zulu', fingerprint: 'zulu' },
    } },
    fingerprint: 'root|alpha:alpha|zulu:zulu',
  });
});

it('retries a missing live child and recreates the source if the recovered record is replaced', async () => {
  const root = recordSource('root');
  const missing = recordSource('child', async () => { throw new Error('fixture record absent'); });
  const available = recordSource('child');
  const replacement = recordSource('replacement');
  const createChild = vi.fn<(id: string) => SessionRecordSource>()
    .mockReturnValueOnce(missing.source).mockReturnValue(available.source);
  const warn = vi.fn();
  const combined = withSubagentSources(root.source, createChild, () => replacement.source, { warn });
  const onReset = vi.fn();
  const disconnected = Promise.withResolvers<RecordEntry>();
  const sink = {
    onReset,
    onEntries(entries: RecordEntry[]) {
      const failure = entries.find(entry => entry.key === 'native-child-error:child');
      if (failure) disconnected.resolve(failure);
    },
  };
  await combined.start(sink);
  root.publish(launch('child'));
  expect(await disconnected.promise).toMatchObject({
    event: { kind: 'subagent_update', subagentSessionId: 'child', status: 'disconnected', summary: 'Error: fixture record absent' },
  });
  expect(warn).toHaveBeenCalledWith('Native child record read failed', { childId: 'child', error: 'Error: fixture record absent' });
  await combined.catchUp?.();
  expect(root.source.catchUp).toHaveBeenCalledOnce();
  expect(available.source.catchUp).toHaveBeenCalledOnce();

  available.reset();
  await replacement.opened;
  expect(onReset).toHaveBeenCalledWith('source_replaced');
  expect(root.source.stop).toHaveBeenCalledOnce();
  expect(available.source.stop).toHaveBeenCalledOnce();
  expect(replacement.source.start).toHaveBeenCalledWith(sink);
  await combined.catchUp?.();
  expect(replacement.source.catchUp).toHaveBeenCalledOnce();
  combined.stop();
  expect(replacement.source.stop).toHaveBeenCalledOnce();
});

it('opens a session whose record names a child with no record of its own, and marks that child disconnected', async () => {
  // A long record launched subagents whose files are gone: the session still opens, only that child says so.
  const root = recordSource('root', async sink => sink.onEntries([launch('gone'), launch('kept')]));
  const gone = recordSource('gone', async () => { throw new Error('fixture record absent'); });
  const kept = recordSource('kept', async sink => sink.onEntries([message('kept:reply')]));
  const combined = withSubagentSources(root.source, id => id === 'gone' ? gone.source : kept.source, () => root.source);
  const seen: RecordEntry[] = [];
  await combined.start({ onReset: vi.fn(), onEntries: entries => seen.push(...entries) });

  expect(seen).toMatchObject([
    { key: 'launch:gone' }, { key: 'launch:kept' },
    { key: 'native-child-error:gone', event: { kind: 'subagent_update', subagentSessionId: 'gone', status: 'disconnected', summary: 'Error: fixture record absent' } },
    { key: 'kept:reply', event: { kind: 'subagent_stream', subagentSessionId: 'kept' } },
  ]);
  await expect(combined.catchUp?.()).resolves.toBeUndefined();
  combined.stop();
});
