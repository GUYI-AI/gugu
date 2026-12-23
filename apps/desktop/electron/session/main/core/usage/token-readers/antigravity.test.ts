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

it('counts only steps after the fork when the parent is unavailable', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time + 1000 } };
  await fixture(id, [base]);
  await fixture(child, [base, { ...base, step_index: 2, created_at: new Date(time + 2000).toISOString() }]);
  expect((await scan([fork, main])).entries).toHaveLength(2);
  expect((await scan([fork])).entries.map(e => e.ts)).toEqual([time + 2000]);
});

it('keeps new fork steps when copied counters are missing or share the creation timestamp', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time } };
  const next = { ...base, step_index: 2, input_tokens: 11, output_tokens: 10, cache_read_tokens: 10 };
  for (const inherited of [base, { ...base, cache_read_tokens: undefined }]) {
    await fixture(id, [inherited]);
    await fixture(child, [inherited, next]);
    const { entries } = await scan([fork, main]);
    expect(entries.filter(e => e.providerSessionId === child).map(e => e.input)).toEqual([11]);
    expect((await scan([fork])).entries).toHaveLength(0);
  }
});

it('recognizes copied steps across case differences and corrections without suppressing later steps', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id.toUpperCase(), createdMs: time } };
  await fixture(id, [base]);
  await fixture(child, [{ ...base, input_tokens: 60 }, { ...base, step_index: 2 }]);
  expect((await scan([main, fork])).entries.map(e => e.input)).toEqual([80, 80]);
});

it('uses only the active managed session snapshot across a missing or blank export', async () => {
  const saved: CachedLogFileSave[] = [];
  const path = await fixture(id, [base]);
  const first = await scan([main], createParsedFileMemory(), saved);
  const memory = createParsedFileMemory();
  hydrateParsedFileMemory(memory, saved);
  await rm(path);
  expect((await scan([main], memory)).entries).toEqual(first.entries);
  expect((await scan([], memory)).entries).toHaveLength(0);
  expect((await scan([{ ...main, providerSessionId: child }], memory)).entries).toHaveLength(0);
  await writeFile(path, '  \n');
  expect((await scan([main], memory)).entries).toEqual(first.entries);
  await fixture(id, [{ ...base, input_tokens: 20 }]);
  expect((await scan([main], memory)).entries[0]?.input).toBe(20);
});

it('accepts an alias for the managed root but never redirects a conversation within it', async () => {
  const parent = root;
  try {
    root = join(parent, 'managed');
    await fixture(id, [base]);
    await symlink(join(root, 'antigravity-cli', 'brain', id), join(root, 'antigravity-cli', 'brain', child), 'junction');
    await symlink(root, join(parent, 'alias'), 'junction');
    root = join(parent, 'alias');
    expect((await scan([main, { ...main, providerSessionId: child }])).entries.map(e => e.providerSessionId)).toEqual([id]);
  } finally {
    root = parent;
  }
});

it('confirms a shortened export before replacing the last complete snapshot', async () => {
  const memory = createParsedFileMemory();
  const file = await fixture(id, [base, { ...base, step_index: 2 }]);
  expect((await scan([main], memory)).entries).toHaveLength(2);
  await fixture(id, [base]);
  expect((await scan([main], memory)).entries).toHaveLength(2);
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await fixture(id, [base], 'antigravity-acp');
  expect((await scan()).entries).toHaveLength(0);
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await rm(file);
  expect((await scan()).entries).toHaveLength(1);
});

it('streams exports larger than 32 MiB and keeps the final value of each step', async () => {
  const file = await fixture(id, []);
  const tool = JSON.stringify({ step_index: 0, type: 'TOOL', content: 'x'.repeat(1024 ** 2) });
  await writeFile(file, tool.concat('\n').repeat(33) + JSON.stringify(base));
  expect((await scan()).entries.map(entry => entry.input)).toEqual([80]);
});

it('can read a valid cold prefix with an unfinished final line and pick up the repair', async () => {
  const memory = createParsedFileMemory();
  const file = await fixture(id, []);
  const prefix = JSON.stringify(base) + '\n';
  await writeFile(file, prefix + '{"step_index":');
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await writeFile(file, prefix + JSON.stringify({ ...base, step_index: 2 }));
  expect((await scan([main], memory)).entries).toHaveLength(2);
  await fixture(id, [{ ...base, status: 'RUNNING' }]);
  for (let i = 0; i < 2; i++) expect((await scan([main], memory)).entries).toHaveLength(2);
});

it('rejects path escapes and linked transcripts', async () => {
  const file = await fixture(id, [base]);
  await link(file, join(root, 'other'));
  expect((await scan([{ ...main, providerSessionId: '../escape' }, main])).entries).toHaveLength(0);
  await symlink(join(root, 'antigravity-cli', 'brain', id), join(root, 'antigravity-cli', 'brain', child), 'junction');
  await rm(join(root, 'other'));
  expect((await scan([{ ...main, providerSessionId: child }])).entries).toHaveLength(0);
});
