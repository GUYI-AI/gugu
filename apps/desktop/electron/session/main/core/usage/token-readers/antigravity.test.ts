import { mkdtemp, mkdir, writeFile, rm, utimes, link, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { collectTokenEntries, createParsedFileMemory, hydrateParsedFileMemory, type CachedLogFileSave,
  type TokenSession } from '../token-scan';
import { antigravityTokenReader } from './antigravity';

let root: string;
const id = 'a67d5580-5342-4412-902f-eaf8ea850534';
const child = 'b67d5580-5342-4412-902f-eaf8ea850534';
const main: TokenSession = { provider: 'antigravity', providerSessionId: id };
const base = { type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-10-13T19:52:43Z',
  step_index: 1, input_tokens: 80, output_tokens: 12, cache_read_tokens: 20, content: 'secret text' };
const time = Date.parse(base.created_at);
const scan = (refs: TokenSession[] = [main], memory = createParsedFileMemory(), save: CachedLogFileSave[] = []) =>
  collectTokenEntries({ providerSessions: refs, memory, readers: [antigravityTokenReader],
    rootsByProvider: { antigravity: [root] }, onSave: row => save.push(row) });

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'local-usage-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function fixture(nativeId: string, rows: unknown[], product = 'antigravity-cli') {
  const dir = join(root, product, 'brain', nativeId, '.system_generated', 'logs');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'transcript_full.jsonl');
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

it('uses the final step state, ignores unknown sessions and notices same-length rewrites', async () => {
  await fixture(child, [base]);
  const file = await fixture(id, [{ ...base, status: 'RUNNING' }, base, { ...base, input_tokens: 90 },
    { ...base, step_index: 2 }, { ...base, step_index: 2, status: 'RUNNING' }], 'antigravity-acp');
  const saved: CachedLogFileSave[] = [];
  const result = await scan([main, main], createParsedFileMemory(), saved);
  expect(result.entries).toHaveLength(1);
  expect(result.entries[0]).toMatchObject({ input: 90, output: 12, cacheRead: 20, cacheWrite: 0, ts: time });
  expect(JSON.stringify(saved)).not.toContain('secret text');
  const fresh = createParsedFileMemory();
  hydrateParsedFileMemory(fresh, saved);
  expect((await scan([main], fresh)).stats.cacheHits).toBe(1);
  await writeFile(file, JSON.stringify(base));
  expect((await scan([main], fresh)).entries[0]?.input).toBe(80);
  await writeFile(file, JSON.stringify({ ...base, input_tokens: 81 }));
  const future = new Date(Date.now() + 3000);
  await utimes(file, future, future);
  const rewritten = await scan([main], fresh);
  expect(rewritten.stats.resumed).toBe(0);
  expect(rewritten.entries[0]?.input).toBe(81);
  await writeFile(file, '{"incomplete":');
  expect((await scan([main], fresh)).entries).toEqual(rewritten.entries);
});

it('never invents zero cache or times for incomplete steps', async () => {
  await fixture(id, [{ ...base, cache_read_tokens: undefined }, { ...base, step_index: 2, created_at: undefined },
    { ...base, step_index: 3, input_tokens: -1 }, { ...base, step_index: 4, cache_read_tokens: 0 }]);
  const { entries } = await scan();
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ cacheRead: 0, input: 80 });
});

it('removes a proven copied prefix and does not guess when the parent is missing', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time + 1000 } };
  await fixture(id, [base]);
  await fixture(child, [base, { ...base, step_index: 2, created_at: new Date(time + 2000).toISOString() }]);
  expect((await scan([fork, main])).entries).toHaveLength(2);
  expect((await scan([fork])).entries).toHaveLength(0);
});

it('rejects path escapes and linked transcripts', async () => {
  const file = await fixture(id, [base]);
  await link(file, join(root, 'other'));
  expect((await scan([{ ...main, providerSessionId: '../escape' }, main])).entries).toHaveLength(0);
  await symlink(join(root, 'antigravity-cli', 'brain', id), join(root, 'antigravity-cli', 'brain', child), 'junction');
  await rm(join(root, 'other'));
  expect((await scan([{ ...main, providerSessionId: child }])).entries).toHaveLength(0);
});
