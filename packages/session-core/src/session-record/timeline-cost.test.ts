import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSessionRecordSource } from './index';
import { TIMELINE_ARCHIVE_VERSION } from './timeline';
import { TIMELINE_COST_BASE_BYTES, timelineCost } from './timeline-cost';

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'timeline-cost-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A sparse file of `bytes` starting with `head`: sizes as large as a long record, no disk spent. */
async function sized(file: string, bytes: number, head = '') {
  await writeFile(file, head);
  const handle = await open(file, 'r+');
  await handle.truncate(bytes);
  await handle.close();
}
const cost = (id: string, archive: string | null = join(dir, `${id}.archive.json`)) =>
  timelineCost(createSessionRecordSource({ harness: 'claude', providerSessionId: id, roots: [dir] }), archive);

it('costs a load without an archive by the whole record it reads', async () => {
  await sized(join(dir, 'short.jsonl'), 4096);
  await sized(join(dir, 'long.jsonl'), 1.55e9);
  expect(await cost('short')).toBe(TIMELINE_COST_BASE_BYTES + 4096);
  expect(await cost('long', null)).toBe(TIMELINE_COST_BASE_BYTES + 1.55e9);
  expect(await cost('gone')).toBe(TIMELINE_COST_BASE_BYTES);
});

it('costs a load from an archive by the archive and what the record grew since', async () => {
  await sized(join(dir, 'long.jsonl'), 1.55e9);
  await sized(join(dir, 'long.archive.json'), 2e6, `{"version":${TIMELINE_ARCHIVE_VERSION},"sourceBytes":${1.55e9 - 1e6},"resume":{}`);
  expect(await cost('long')).toBe(TIMELINE_COST_BASE_BYTES + 3 * 2e6 + 1e6);
  // An archive of another version is not restored: the load reads the whole record.
  await sized(join(dir, 'long.archive.json'), 2e6, `{"version":${TIMELINE_ARCHIVE_VERSION - 1},"sourceBytes":${1.55e9},"resume":{}`);
  expect(await cost('long')).toBe(TIMELINE_COST_BASE_BYTES + 1.55e9);
});
