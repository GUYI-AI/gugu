import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awaitFact } from '../../../../../../../tests/support/awaitFact';
import { log } from '@main/lib/logger';
import { MAX_WATCHES, openRecordWatches, stopAllRecordWaits, stopRecordWait, waitForRecord, type RecordArrivalEnd } from './record-arrival';

vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

// Real folders and the real file system watch (the platform's own): an agent creating its record, as on a machine.
const roots: string[] = [];
const root = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gugu-record-arrival-'));
  roots.push(dir);
  return dir;
};
const ends = () => {
  const seen: RecordArrivalEnd[] = [];
  return { seen, onEnd: (end: RecordArrivalEnd) => seen.push(end) };
};

afterEach(async () => {
  stopAllRecordWaits();
  expect(openRecordWatches(), 'every wait closed its watches').toBe(0);
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('waiting for an agent record to be written', () => {
  it('arrives the moment the file is written into a folder that exists, and closes its watch', async () => {
    const projects = await root();
    const file = join(projects, 'sess-1.jsonl');
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', file, onEnd);
    expect(openRecordWatches()).toBe(1);
    await writeFile(file, '{"type":"queue-operation"}\n');
    await awaitFact('the record arrived', () => seen.length > 0 || undefined);
    expect(seen).toEqual([{ kind: 'arrived', path: file }]);
    expect(openRecordWatches()).toBe(0);
  });

  it('a new working folder: watches the nearest folder there is, moves down as each folder appears', async () => {
    const projects = await root();
    const file = join(projects, '-Users-me-new-work', 'sess-1.jsonl');
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', file, onEnd);
    expect(openRecordWatches(), 'one watch, on the folder that exists').toBe(1);
    await mkdir(join(projects, '-Users-me-new-work'));
    await awaitFact('the watch moved into the new folder', () => vi.mocked(log.info).mock.calls
      .some(([message, fields]) => message === 'sessionTimeline: watching for a record' && (fields as { dir?: string }).dir === join(projects, '-Users-me-new-work')) || undefined);
    expect(openRecordWatches(), 'the one watch moved, not a second one').toBe(1);
    await writeFile(file, '{"type":"queue-operation"}\n');
    await awaitFact('the record arrived', () => seen.length > 0 || undefined);
    expect(seen).toEqual([{ kind: 'arrived', path: file }]);
  });

  it('a file written the moment its watch is taken, before the platform watch holds, is found by the one look after', async () => {
    // macOS reports nothing made before its folder watch starts (FSEvents): at 0 ms, 24 of 30 were missed on mac1. Ten
    // at once, with a window that runs out long before 45 s: a miss is a timeout here, not a pass by luck.
    const projects = await root();
    const waits = Array.from({ length: 10 }, (_, index) => ({ file: join(projects, `sess-${index}.jsonl`), ...ends() }));
    for (const [index, wait] of waits.entries()) {
      waitForRecord(`conv-${index}`, wait.file, wait.onEnd, 2_000);
      writeFileSync(wait.file, '{"type":"queue-operation"}\n');
    }
    await awaitFact('every wait ended', () => waits.every((wait) => wait.seen.length > 0) || undefined);
    expect(waits.map((wait) => wait.seen[0]?.kind)).toEqual(Array(10).fill('arrived'));
  });

  it('an empty file, or a first line still being written, is not the record yet; a whole first line is', async () => {
    const projects = await root();
    const file = join(projects, 'sess-1.jsonl');
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', file, onEnd);
    await writeFile(file, '');
    await writeFile(file, '{"type":"queue-op');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).toEqual([]);
    await writeFile(file, '{"type":"queue-operation"}\n');
    await awaitFact('the record arrived', () => seen.length > 0 || undefined);
    expect(seen[0]?.kind).toBe('arrived');
  });

  it('a record already there arrives at once, without a watch', async () => {
    const projects = await root();
    const file = join(projects, 'sess-1.jsonl');
    await writeFile(file, '{"type":"queue-operation"}\n');
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', file, onEnd);
    expect(seen).toEqual([{ kind: 'arrived', path: file }]);
    expect(openRecordWatches()).toBe(0);
  });

  it('several viewers of one conversation share one wait; each hears the end once', async () => {
    const projects = await root();
    const file = join(projects, 'sess-1.jsonl');
    const first = ends();
    const second = ends();
    waitForRecord('conv-1', file, first.onEnd);
    waitForRecord('conv-1', file, second.onEnd);
    expect(openRecordWatches()).toBe(1);
    await writeFile(file, 'x\n');
    await awaitFact('both heard it', () => (first.seen.length && second.seen.length) || undefined);
    expect([first.seen, second.seen]).toEqual([[{ kind: 'arrived', path: file }], [{ kind: 'arrived', path: file }]]);
  });

  it('the session stopping ends its wait and closes every watch', async () => {
    const projects = await root();
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', join(projects, 'a', 'sess-1.jsonl'), onEnd);
    expect(openRecordWatches()).toBe(1);
    stopRecordWait('conv-1');
    expect(seen).toEqual([{ kind: 'stopped', reason: 'session' }]);
    expect(openRecordWatches()).toBe(0);
  });

  it('the window passing ends the wait as a timeout and closes its watch', async () => {
    const projects = await root();
    const { seen, onEnd } = ends();
    waitForRecord('conv-1', join(projects, 'sess-1.jsonl'), onEnd, 50);
    await awaitFact('the window passed', () => seen.length > 0 || undefined);
    expect(seen).toEqual([{ kind: 'timeout' }]);
    expect(openRecordWatches()).toBe(0);
  });

  it('a reset ends every wait', async () => {
    const projects = await root();
    const one = ends();
    const two = ends();
    waitForRecord('conv-1', join(projects, 'sess-1.jsonl'), one.onEnd);
    waitForRecord('conv-2', join(projects, 'sess-2.jsonl'), two.onEnd);
    stopAllRecordWaits();
    expect([one.seen, two.seen]).toEqual([[{ kind: 'stopped', reason: 'reset' }], [{ kind: 'stopped', reason: 'reset' }]]);
  });

  it('a path that is not one fails loud, and so does the watch limit', async () => {
    const nothing = ends();
    waitForRecord('conv-0', 'sess-0.jsonl', nothing.onEnd);
    expect(nothing.seen[0]).toMatchObject({ kind: 'failed' });

    const projects = await root();
    const waiters = Array.from({ length: MAX_WATCHES }, () => ends());
    waiters.forEach((waiter, index) => waitForRecord(`conv-${index}`, join(projects, `sess-${index}.jsonl`), waiter.onEnd));
    expect(openRecordWatches()).toBe(MAX_WATCHES);
    const over = ends();
    waitForRecord('conv-over', join(projects, 'sess-over.jsonl'), over.onEnd);
    expect(over.seen[0]).toMatchObject({ kind: 'failed', error: { message: expect.stringContaining('watch limit') } });
    expect(openRecordWatches()).toBe(MAX_WATCHES);
  });
});
