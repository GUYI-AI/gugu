import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import type { RecordEntry, SessionRecordResume, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { withSubagentSources } from './subagent-sources';
import { createJsonlTailSource } from './jsonl-tail-source';

const readBytes = vi.hoisted(() => ({ suffix: '', total: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, async open(...args: Parameters<typeof actual.open>) {
    const handle = await actual.open(...args);
    if (readBytes.suffix && String(args[0]).endsWith(readBytes.suffix)) {
      const read = handle.read.bind(handle);
      handle.read = (async (...readArgs: unknown[]) => {
        const result = await Reflect.apply(read, handle, readArgs) as { bytesRead: number };
        readBytes.total += result.bytesRead;
        return result;
      }) as typeof handle.read;
    }
    return handle;
  } };
});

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
  const root = recordSource('root', async sink => { await sink.onEntries([launch('first'), launch('second')]); });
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
  await first.opened;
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
  await second.opened;
  second.publish(message('second:reply'), { key: 'second:end', boundary: { kind: 'turn_aborted' } });
  secondRead.resolve();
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

it('pages known children in launch order and reads only their warm suffixes with one active reader', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'indexed-native-children-'));
  const options = { indexFile: join(directory, 'index'), indexWorkDir: directory, tailDriver: 'external' as const };
  const ids = Array.from({ length: 80 }, (_, n) => `child-${79 - n}`);
  const pathOf = (id: string) => join(directory, `${id}.child-fixture.jsonl`);
  const line = (key: string, text: string) => JSON.stringify({ key, text }) + '\n';
  let active = 0, peak = 0;
  const createChild = (id: string): SessionRecordSource => {
    const source = createJsonlTailSource({ harness: 'claude', providerSessionId: id, roots: [directory] }, options, {
      name: 'indexed fixture', resumeVersion: 1, resolve: async () => pathOf(id), initial: () => ({}),
      decode: record => [message(String(record.key))],
    });
    let open = true;
    peak = Math.max(peak, ++active);
    return { ...source, stop() { if (open) { open = false; active--; source.stop(); } } };
  };
  const makeRoot = (cold: boolean): SessionRecordSource => {
    const root = recordSource('root', async sink => { if (cold) await sink.onEntries(ids.map(launch)); });
    return withSubagentSources(root.source, createChild, () => makeRoot(true), options);
  };
  const cold = makeRoot(true);
  const warm = makeRoot(false);
  try {
    let historyBytes = 0;
    for (const id of ids) {
      const initial = line(`${id}:old`, 'x'.repeat(32 * 1024));
      historyBytes += Buffer.byteLength(initial);
      await writeFile(pathOf(id), initial);
    }
    readBytes.suffix = '.child-fixture.jsonl';
    const seen: string[] = [];
    const sink = { onReset: vi.fn(), onEntries: (entries: RecordEntry[]) => { seen.push(...entries.map(entry => entry.key)); } };
    await cold.start(sink);
    expect(seen).toEqual([...ids.map(id => `launch:${id}`), ...ids.map(id => `${id}:old`)]);
    expect(readBytes.total).toBe(historyBytes);
    expect(peak).toBe(1);
    expect(active).toBe(0);
    const budget = { remainingBytes: historyBytes };
    const resume = await cold.resumePoint!(budget);
    expect(budget.remainingBytes).toBe(0);
    expect(resume).not.toBeNull();
    expect(Buffer.byteLength(JSON.stringify(resume))).toBeLessThan(512);
    expect(JSON.stringify(resume)).not.toContain(ids[0]);
    cold.stop();

    const first = line('first suffix', 'new');
    const last = line('last suffix', 'new');
    await appendFile(pathOf(ids[0]), first);
    await appendFile(pathOf(ids.at(-1)!), last);
    seen.length = 0;
    readBytes.total = 0;
    await warm.start(sink, resume!);
    expect(seen).toEqual(['first suffix', 'last suffix']);
    expect(readBytes.total).toBe(Buffer.byteLength(first + last));
    expect(peak).toBe(1);
    expect(active).toBe(0);
    expect(sink.onReset).not.toHaveBeenCalled();

    const late = line('old child still follows', 'late');
    await appendFile(pathOf(ids[0]), late);
    await warm.catchUp!();
    expect(seen).toEqual(['first suffix', 'last suffix', 'old child still follows']);
    expect(readBytes.total).toBe(Buffer.byteLength(first + last + late));
  } finally {
    readBytes.suffix = '';
    readBytes.total = 0;
    cold.stop();
    warm.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['start', 'catchUp'])('waits for indexed child replacement during %s', async (phase) => {
  const directory = await mkdtemp(join(tmpdir(), 'indexed-native-child-reset-'));
  const root = recordSource('root', async events => { await events.onEntries([launch('child')]); });
  let invalidate = phase === 'start';
  const child = recordSource('child', async events => { if (invalidate) events.onReset('source_replaced'); });
  const allowReplacement = Promise.withResolvers<void>();
  const replacement = recordSource('replacement', async events => {
    await allowReplacement.promise;
    await events.onEntries([message('replacement')]);
  });
  const combined = withSubagentSources(root.source, () => child.source, () => replacement.source, {
    indexFile: join(directory, 'index'), indexWorkDir: directory, tailDriver: 'external',
  });
  const seen: string[] = [];
  let ready = false;
  const sink = {
    onEntries: (entries: RecordEntry[]) => { seen.push(...entries.map(entry => entry.key)); },
    onReset: (reason: string) => { seen.push(reason); },
  };
  const started = (async () => {
    await combined.start(sink);
    if (phase === 'catchUp') {
      invalidate = true;
      await combined.catchUp?.();
    }
    ready = true;
  })();
  try {
    await replacement.opened;
    expect(ready).toBe(false);
    allowReplacement.resolve();
    await started;
    expect(seen).toEqual(['launch:child', 'source_replaced', 'replacement']);
    expect(child.source.stop).toHaveBeenCalledTimes(phase === 'start' ? 1 : 2);
  } finally {
    allowReplacement.resolve();
    await started.catch(() => {});
    combined.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

it('blocks parent checkpoints after a live child fails delivery and resumes the child from the last committed position', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'indexed-child-delivery-'));
  const path = join(directory, 'child.jsonl');
  const options = { indexFile: join(directory, 'decoder'), indexWorkDir: directory, tailDriver: 'external' as const };
  const createChild = (id: string) => createJsonlTailSource({ harness: 'claude', providerSessionId: id, roots: [directory] }, options, {
    name: 'checkpoint fixture', resumeVersion: 1, resolve: async () => path, initial: () => ({}),
    decode: record => [message(String(record.key))],
  });
  const makeSource = (cold: boolean): SessionRecordSource => {
    const root = recordSource('root', async events => { if (cold) await events.onEntries([launch('child')]); });
    return withSubagentSources(root.source, createChild, () => makeSource(true), options);
  };
  const first = makeSource(true);
  const reopened = makeSource(false);
  const seen: string[] = [];
  const onError = vi.fn();
  const onReset = vi.fn();
  const sink = { onError, onReset, onEntries: (entries: RecordEntry[]) => {
    for (const entry of entries) {
      if (entry.key === 'unapplied') throw new Error('child block refused');
      seen.push(entry.key);
    }
  } };
  const records = (...keys: string[]) => keys.map(key => JSON.stringify({ key }) + '\n').join('');
  try {
    await writeFile(path, records('committed'));
    await first.start(sink);
    const committed = await first.resumePoint!();
    expect(committed).not.toBeNull();
    await appendFile(path, records('partially-applied', 'unapplied'));

    await expect(first.catchUp!()).rejects.toThrow('child block refused');
    expect(onError).toHaveBeenCalledOnce();
    expect(seen).toEqual(['launch:child', 'committed', 'partially-applied']);
    await appendFile(path, records('later'));
    await expect(first.resumePoint!()).rejects.toThrow('child block refused');
    await expect(first.catchUp!()).rejects.toThrow('child block refused');
    expect(onReset).not.toHaveBeenCalled();
    first.stop();

    const replayed: string[] = [];
    await reopened.start({ onReset, onEntries: entries => replayed.push(...entries.map(entry => entry.key)) }, committed!);
    expect(replayed).toEqual(['partially-applied', 'unapplied', 'later']);
    expect(onReset).not.toHaveBeenCalled();
  } finally {
    first.stop();
    reopened.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
