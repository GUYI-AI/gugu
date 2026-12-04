import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DISPLAY_DIRECTORY_SCHEMA } from './display-directory-schema';
import { estimateFoldHeap, FOLD_HEAP_MULTIPLIER } from './fold-admission';
import type { FoldRequest } from './fold';

let userData: string;
beforeEach(async () => { userData = await mkdtemp(join(tmpdir(), 'gugu-fold-admission-')); });
afterEach(async () => { await rm(userData, { recursive: true, force: true }); });

const request = (recordPath?: string): FoldRequest => ({ sessionId: 'estimate-test', userData,
  locator: { harness: 'claude', providerSessionId: 'estimate-test', roots: [], ...(recordPath ? { recordPath } : {}) } });

async function record(bytes: number): Promise<string> {
  const path = join(userData, 'record.jsonl');
  await writeFile(path, Buffer.alloc(bytes, 'x'));
  return path;
}

it('counts the whole record for a session never folded', async () => {
  expect(await estimateFoldHeap(request(await record(1000)))).toBe(1000 * FOLD_HEAP_MULTIPLIER);
});

it('counts the current segment plus the records after the committed head, reading the record path from the head', async () => {
  const path = await record(1000);
  const directory = join(userData, 'session-display', 'estimate-test');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'segment-3.jsonl'), Buffer.alloc(200, 'y'));
  const db = new Database(join(directory, 'directory.sqlite'));
  db.exec(DISPLAY_DIRECTORY_SCHEMA);
  db.prepare('INSERT INTO head (id, lineage, generation, json) VALUES (1, 1, 2, ?)')
    .run(JSON.stringify({ generation: 2, currentSegment: 3, sourceBytes: 700, source: { path } }));
  db.prepare('INSERT INTO segments (generation, number, file, json) VALUES (2, 3, ?, ?)').run('segment-3.jsonl', '{}');
  db.close();
  expect(await estimateFoldHeap(request())).toBe((200 + 300) * FOLD_HEAP_MULTIPLIER);
});

it('is unknown (Infinity) when no record can be found', async () => {
  expect(await estimateFoldHeap(request())).toBe(Infinity);
  expect(await estimateFoldHeap(request(join(userData, 'missing.jsonl')))).toBe(Infinity);
});
