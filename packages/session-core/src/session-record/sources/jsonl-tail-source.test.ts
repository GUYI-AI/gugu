import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordEntry, SessionRecordLocator, SessionRecordSource, SessionRecordSourceEvents } from '../contract';
import { CodexRecordEvents } from './codex-record-events';
import { createJsonlTailSource } from './jsonl-tail-source';
import { SessionRecordNotWrittenError } from './shared';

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
  it('a source stopped while its start reads the record before the tail stops reading, and the start ends', async () => {
    const { file, locator, events, format, keep } = await fixture();
    await writeFile(file, '{"id":"first"}\n');
    const prefixes = Promise.withResolvers<[]>();
    const source = keep(createJsonlTailSource(locator, { tailDriver: 'external' }, { ...format, prefixes: () => prefixes.promise }));

    const starting = source.start(events);
    await new Promise((resolve) => setTimeout(resolve, 20));
    source.stop();
    prefixes.resolve([]);

    await expect(starting).resolves.toBeUndefined();
    expect(events.onEntries).not.toHaveBeenCalled();
  });

  it('waits for native readiness and reads the first available file without a reset', async () => {
    const { file, locator, order, events, format, keep } = await fixture();
    const ready = Promise.withResolvers<void>();
    let written = false;
    const driver = new CodexRecordEvents(locator, vi.fn(), vi.fn());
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

  it('carries snapshot prefix state into the current file', async () => {
    const { root, file, locator, order, events, format, keep } = await fixture();
    const prefix = join(root, 'prefix.jsonl');
    const prefixLine = '{"id":"parent"}\n';
    await writeFile(prefix, prefixLine + '{"id":"past-fork"}\n');
    await writeFile(file, '{"id":"child"}\n');
    const watch = vi.fn(() => new CodexRecordEvents(locator, vi.fn(), vi.fn()));
    const source = keep(createJsonlTailSource(locator, { readMode: 'snapshot' }, {
      ...format, watch,
      prefixes: async () => [{ path: prefix, endByteOffset: Buffer.byteLength(prefixLine) }],
    }));
    await source.start(events, { data: null, fingerprint: 'old' });
    await source.catchUp?.();

    expect(order).toEqual(['source_replaced', 'parent:1', 'child:2']);
    expect(watch).not.toHaveBeenCalled();
    expect(await source.resumePoint?.()).toBeNull();
  });
});
