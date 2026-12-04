import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordEntry, SessionRecordLocator, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { CodexRecordEvents } from './codex-record-events';
import { createJsonlTailSource } from './jsonl-tail-source';
import { SessionRecordNotWrittenError } from './shared';
import { TailReader } from './tail-reader';

type Format = Parameters<typeof createJsonlTailSource<{ count: number }>>[2];
const disposers: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (disposers.length) await disposers.pop()?.();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jsonl-tail-source-'));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'current.jsonl');
  const locator: SessionRecordLocator = { harness: 'codex', providerSessionId: 'thread', roots: [root] };
  const entries: RecordEntry[] = [];
  const order: string[] = [];
  const events = {
    onEntries: vi.fn((batch: RecordEntry[]) => {
      entries.push(...batch);
      order.push(...batch.map((entry) => entry.key));
    }),
    onReset: vi.fn((reason: string) => { order.push(reason); }),
  } satisfies SessionRecordSourceEvents;
  const format = {
    name: 'fixture',
    resumeVersion: 2,
    resolve: async () => file,
    initial: () => ({ count: 0 }),
    decode: (record, state) => [{ key: `${String(record.id)}:${++state.count}`, boundary: { kind: 'turn_end' } }],
  } satisfies Format;
  const keep = (source: SessionRecordSource) => {
    disposers.push(() => source.stop());
    return source;
  };
  return { root, file, locator, entries, order, events, format, keep };
}

describe('shared JSONL record source', () => {
  it('waits for native readiness and reads the first available file without a reset', async () => {
    const { file, locator, order, events, format, keep } = await fixture();
    const ready = Promise.withResolvers<void>();
    let written = false;
    const driver = new CodexRecordEvents(locator, vi.fn());
    vi.spyOn(driver, 'ready').mockReturnValue(ready.promise);
    const includeFile = vi.spyOn(driver, 'includeFile').mockResolvedValue(undefined);
    const activate = vi.spyOn(driver, 'activate').mockImplementation(() => {});
    const stop = vi.spyOn(driver, 'stop');
    const resolve = vi.fn(async () => {
      if (!written) throw new SessionRecordNotWrittenError('first line is not written', [file]);
      return file;
    });
    const source = keep(createJsonlTailSource(locator, { tailDriver: 'external' }, {
      ...format, resolve, watch: () => driver, awaitsRecord: true, continuesElsewhere: true,
    }));

    const starting = source.start(events);
    expect(resolve).not.toHaveBeenCalled();
    ready.resolve();
    await starting;
    expect(source.awaiting?.()).toBe(true);
    expect(events.onEntries).not.toHaveBeenCalled();
    expect(includeFile).not.toHaveBeenCalled();

    await writeFile(file, '{"id":"first"}\n');
    written = true;
    await activate.mock.calls[0]![0](true);
    expect(source.awaiting?.()).toBe(false);
    expect(order).toEqual(['first:1']);
    expect(includeFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('resets a stale save and then resets before reading a replacement segment', async () => {
    const { root, file, locator, order, events, format, keep } = await fixture();
    const replacement = join(root, 'replacement.jsonl');
    let current = file;
    await writeFile(file, '{"id":"first"}\n');
    await writeFile(replacement, '{"id":"next"}\n');
    const source = keep(createJsonlTailSource(locator, { tailDriver: 'external' }, {
      ...format, resolve: async () => current, continuesElsewhere: true,
    }));
    await source.start(events, { data: { version: 1, path: file }, fingerprint: 'old' });
    current = replacement;
    await source.catchUp?.();
    await source.catchUp?.();

    expect(order).toEqual(['source_replaced', 'first:1', 'source_replaced', 'next:1']);
    expect(await source.resumePoint?.()).toMatchObject({ data: { version: 2, path: replacement } });
  });

  it('keeps a rejected delivery blocked even when the resolver finds a continuation', async () => {
    const { root, file, locator, order, events, format, keep } = await fixture();
    const replacement = join(root, 'replacement.jsonl');
    let current = file;
    const source = keep(createJsonlTailSource(locator, { tailDriver: 'external' }, {
      ...format, resolve: async () => current, continuesElsewhere: true,
    }));
    await writeFile(file, '{"id":"first"}\n');
    await source.start(events);
    await appendFile(file, '{"id":"failed"}\n');
    events.onEntries.mockImplementationOnce(() => { throw new Error('delivery failed'); });
    await expect(source.catchUp?.()).rejects.toThrow('delivery failed');
    await writeFile(replacement, '{"id":"next"}\n');
    current = replacement;

    await expect(source.catchUp?.()).rejects.toThrow('delivery failed');
    await expect(source.resumePoint?.()).rejects.toThrow('delivery failed');
    expect(order).toEqual(['first:1']);
  });

  it('holds another source cursor until the first source has applied and checkpointed its block', async () => {
    const { root, file, locator, format, keep } = await fixture();
    const childFile = join(root, 'child.jsonl');
    await writeFile(file, '{"id":"root"}\n');
    await writeFile(childFile, '{"id":"child"}\n');
    const rootEntered = Promise.withResolvers<void>();
    const finishRootEntries = Promise.withResolvers<void>();
    const rootCheckpoint = Promise.withResolvers<void>();
    const finishRootCheckpoint = Promise.withResolvers<void>();
    const secondQueued = Promise.withResolvers<void>();
    let pending = Promise.resolve();
    let attempted = 0;
    const options = {
      tailDriver: 'external' as const,
      applyBlock(apply: () => Promise<void>): Promise<void> {
        if (++attempted === 2) secondQueued.resolve();
        const task = pending.then(apply);
        pending = task.catch(() => {});
        return task;
      },
    };
    const parent = keep(createJsonlTailSource(locator, options, format));
    const child = keep(createJsonlTailSource(locator, options, { ...format, resolve: async () => childFile }));
    const published: string[] = [];
    const parentRead = parent.start({
      async onEntries() {
        rootEntered.resolve();
        await finishRootEntries.promise;
        published.push('parent applied');
      },
      onReset() {},
      async onCheckpoint() {
        rootCheckpoint.resolve();
        await finishRootCheckpoint.promise;
        published.push('parent checkpointed');
      },
    });
    await rootEntered.promise;
    const childRead = child.start({
      onEntries() { published.push('child applied'); },
      onReset() {},
      onCheckpoint() { published.push('child checkpointed'); },
    });
    try {
      expect(await Promise.race([secondQueued.promise.then(() => 'queued'), childRead.then(() => 'finished')])).toBe('queued');
      expect(await child.resumePoint?.()).toMatchObject({ data: { tail: { lineOffset: 0 }, state: { format: { count: 0 } } } });
      finishRootEntries.resolve();
      await rootCheckpoint.promise;
      expect(published).toEqual(['parent applied']);
      expect(await child.resumePoint?.()).toMatchObject({ data: { tail: { lineOffset: 0 } } });
    } finally {
      finishRootEntries.resolve();
      finishRootCheckpoint.resolve();
      await Promise.all([parentRead, childRead]);
    }
    expect(published).toEqual(['parent applied', 'parent checkpointed', 'child applied', 'child checkpointed']);
  });

  it('keeps the fork history on disk and resumes a tree using only its next line', async () => {
    const { root, file, locator, format, keep } = await fixture();
    const options = { indexFile: join(root, 'tree-decoder'), tailDriver: 'external' as const };
    const adapter: Format = {
      ...format,
      node(record) {
        return {
          id: String(record.id),
          parent: typeof record.parent === 'string' ? record.parent : null,
          kind: record.fork ? 'rewind' : 'line',
        };
      },
    };
    const encode = (id: string, parent: string | null, fork = false) => JSON.stringify({ id, parent, fork }) + '\n';
    const rootLine = encode('root', null);
    await writeFile(file, rootLine);
    const seed = keep(createJsonlTailSource(locator, options, adapter));
    await seed.start({ onEntries() {}, onReset() {} });
    const small = await seed.resumePoint?.();
    seed.stop();

    let parent = 'root';
    const lines = [rootLine];
    for (let i = 0; i < 1100; i++) {
      const next = `kept-${i}`;
      lines.push(encode(`discarded-${i}`, parent), encode(next, parent, true));
      parent = next;
    }
    await writeFile(file, lines.join(''));
    const source = keep(createJsonlTailSource(locator, options, adapter));
    const visible: string[] = [];
    const onReset = vi.fn(() => { visible.length = 0; });
    await source.start({ onEntries: entries => { visible.push(...entries.map(entry => entry.key)); }, onReset });
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(visible).toHaveLength(1101);
    expect(visible.some(key => key.startsWith('discarded'))).toBe(false);
    const resume = await source.resumePoint?.();
    source.stop();
    expect(Buffer.byteLength(JSON.stringify(resume)) - Buffer.byteLength(JSON.stringify(small))).toBeLessThan(128);

    await appendFile(file, encode('next', parent));
    const resumed = keep(createJsonlTailSource(locator, options, adapter));
    const readInitial = vi.spyOn(TailReader.prototype, 'readInitial');
    const suffix: string[] = [];
    try {
      await resumed.start({ onEntries: entries => { suffix.push(...entries.map(entry => entry.key)); }, onReset }, resume!);
      expect(readInitial).not.toHaveBeenCalled();
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(suffix).toEqual(['next:1102']);
    } finally {
      readInitial.mockRestore();
    }
  });

  it('keeps snapshot prefix entries unseekable and carries their state into the current file', async () => {
    const { root, file, locator, entries, order, events, format, keep } = await fixture();
    const prefix = join(root, 'prefix.jsonl');
    const prefixLine = '{"id":"parent"}\n';
    await writeFile(prefix, prefixLine + '{"id":"past-fork"}\n');
    await writeFile(file, '{"id":"child"}\n');
    const watch = vi.fn(() => new CodexRecordEvents(locator, vi.fn()));
    const source = keep(createJsonlTailSource(locator, { readMode: 'snapshot', fill: true }, {
      ...format, watch,
      prefixes: async () => [{ path: prefix, endByteOffset: Buffer.byteLength(prefixLine) }],
    }));
    await source.start(events, { data: null, fingerprint: 'old' });
    await source.catchUp?.();

    expect(order).toEqual(['source_replaced', 'parent:1', 'child:2']);
    expect(watch).not.toHaveBeenCalled();
    expect(entries[0]?.position).toBeUndefined();
    expect(entries[1]).toMatchObject({ position: 0, state: { format: { count: 1 } } });
    expect(await source.resumePoint?.()).toBeNull();
  });
});
