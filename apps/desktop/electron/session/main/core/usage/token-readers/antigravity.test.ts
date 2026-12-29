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

it('retains a verified same-second fork boundary when only the child survives a restart', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time } };
  const saved: CachedLogFileSave[] = [];
  await fixture(id, [base]);
  await fixture(child, [base, { ...base, step_index: 2, input_tokens: 11 }]);
  await scan([main, fork], createParsedFileMemory(), saved);
  const memory = createParsedFileMemory();
  hydrateParsedFileMemory(memory, saved);
  expect((await scan([fork], memory)).entries.map(e => e.input)).toEqual([11]);
  await fixture(child, [base, { ...base, step_index: 2, input_tokens: 11 },
    { ...base, step_index: 3, input_tokens: 5, created_at: new Date(time + 2000).toISOString() }]);
  expect((await scan([fork], memory)).entries.map(e => e.input)).toEqual([11, 5]);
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
  const old = new Date(Date.now() - 60_000);
  await utimes(file, old, old);
  expect((await scan([main], memory)).entries).toHaveLength(2);
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await fixture(id, [{ ...base, input_tokens: 43 }], 'antigravity-acp');
  expect((await scan()).entries).toHaveLength(0);
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await rm(file);
  expect((await scan()).entries).toHaveLength(1);
});

it('counts compatible exports once, even when only the alternate grows', async () => {
  const memory = createParsedFileMemory();
  await fixture(id, [base]);
  await fixture(id, [base], 'antigravity-acp');
  expect((await scan([main], memory)).entries).toHaveLength(1);
  await fixture(id, [base, { ...base, step_index: 2 }], 'antigravity-acp');
  expect((await scan([main], memory)).entries).toHaveLength(2);
});

it('streams exports larger than 32 MiB and keeps the final value of each step', async () => {
  const file = await fixture(id, []);
  const tool = JSON.stringify({ step_index: 0, type: 'TOOL', content: 'x'.repeat(1024 ** 2) });
  await writeFile(file, tool.concat('\n').repeat(33) + JSON.stringify(base));
  expect((await scan()).entries.map(entry => entry.input)).toEqual([80]);
});

it('skips an oversized tool line without swallowing later usage', async () => {
  const file = await fixture(id, []);
  const tool = JSON.stringify({ step_index: 0, type: 'TOOL', content: 'x'.repeat(33 * 1024 ** 2) });
  await writeFile(file, tool + '\n' + JSON.stringify(base) + '\n');
  const result = await scan();
  expect(result.entries.map(entry => entry.input)).toEqual([80]);
  expect(result.stats.incompleteSnapshots).toBeFalsy();
});

it('protects a skipped oversized usage record even if the marker crosses a chunk', async () => {
  const file = await fixture(id, []);
  const prefix = '{"type":'.padEnd(1024 ** 2 - 3);
  const line = prefix + '"PLANNER_RESPONSE","text":"' + 'x'.repeat(32 * 1024 ** 2) + '"}';
  await writeFile(file, line + '\n' + JSON.stringify(base) + '\n');
  const result = await scan();
  expect(result.entries.map(entry => entry.input)).toEqual([80]);
  expect(result.stats.incompleteSnapshots).toBe(true);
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

it('keeps shrink confirmation across worker restarts, without accepting a partial export', async () => {
  const saved: CachedLogFileSave[] = [];
  const restart = () => {
    const memory = createParsedFileMemory();
    hydrateParsedFileMemory(memory, saved);
    return scan([main], memory, saved);
  };
  const file = await fixture(id, [base, { ...base, step_index: 2 }]);
  await restart();
  await fixture(id, [base]);
  expect((await restart()).entries).toHaveLength(2);
  expect((await restart()).entries).toHaveLength(2);
  const old = new Date(Date.now() - 60_000);
  await utimes(file, old, old);
  expect((await restart()).entries).toHaveLength(2);
  expect((await restart()).entries).toHaveLength(1);
  expect((await restart()).stats.cacheHits).toBe(1);
  await writeFile(file, JSON.stringify(base) + '\n' + JSON.stringify({ ...base, step_index: 2 }) + '\n{"step_index":');
  expect((await restart()).entries).toHaveLength(2);
  expect((await restart()).entries).toHaveLength(2);
});

it('preserves the last complete step when its counters disappear and a later step arrives', async () => {
  const memory = createParsedFileMemory();
  await fixture(id, [base, { ...base, step_index: 2, input_tokens: 15 }]);
  await scan([main], memory);
  await fixture(id, [base, { ...base, step_index: 2, cache_read_tokens: undefined }, { ...base, step_index: 3 }]);
  for (let i = 0; i < 2; i++) {
    expect((await scan([main], memory)).entries.map(e => e.input)).toEqual([80, 15, 80]);
  }
  await fixture(id, [base, { ...base, step_index: 2, input_tokens: 10 }, { ...base, step_index: 3 }]);
  expect((await scan([main], memory)).entries.map(e => e.input)).toEqual([80, 10, 80]);
});

it('counts a UUID once and keeps the managed cache across a product directory change', async () => {
  const memory = createParsedFileMemory();
  const original = await fixture(id, [base], 'antigravity-acp');
  const result = await scan([main, { ...main, providerSessionId: id.toUpperCase() }], memory);
  expect(result.entries).toHaveLength(1);
  expect((await scan([{ ...main, providerSessionId: id.toUpperCase() }], memory)).entries).toEqual(result.entries);
  await rm(original);
  await fixture(id, []);
  expect((await scan([main], memory)).entries).toEqual(result.entries);
  await fixture(id, [{ ...base, input_tokens: 30 }]);
  expect((await scan([main], memory)).entries[0]?.input).toBe(30);
});

it('uses only the same configured root while its junction is offline', async () => {
  const parent = root;
  const memory = createParsedFileMemory();
  try {
    root = join(parent, 'actual');
    await fixture(id, [base]);
    const target = root;
    root = join(parent, 'alias');
    await symlink(target, root, 'junction');
    await scan([main], memory);
    await rm(root, { recursive: true });
    expect((await scan([main], memory)).entries).toHaveLength(1);
    root = join(parent, 'other');
    expect((await scan([main], memory)).entries).toHaveLength(0);
  } finally {
    root = parent;
  }
});

it('checks precision and stops matching a copied prefix after the histories diverge', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time } };
  const later = { ...base, step_index: 2, created_at: new Date(time + 5000).toISOString() };
  await fixture(child, [{ ...base, created_at: new Date(time + 500).toISOString() }, later]);
  expect((await scan([fork])).entries.map(e => e.ts)).toEqual([time + 5000]);
  await fixture(id, [base, later, { ...later, step_index: 3 }]);
  await fixture(child, [base, { ...later, input_tokens: 9 }, { ...later, step_index: 3 }]);
  expect((await scan([main, fork])).entries.filter(e => e.providerSessionId === child).map(e => e.input)).toEqual([9, 80]);
});

it('does not block other days for drafts, valid footers or unfinished non-billed steps', async () => {
  const draft = { ...main, providerSessionId: '', sessionId: 'unstarted' };
  const file = await fixture(id, [base]);
  expect((await scan([main, draft])).stats.incompleteSnapshots).toBeFalsy();
  for (const status of ['RUNNING', 'CANCELLED', 'ERROR']) {
    await fixture(id, [base, { ...base, step_index: 2, status }]);
    expect((await scan()).stats.incompleteSnapshots).toBeFalsy();
  }
  await writeFile(file, JSON.stringify(base) + '\n{"type":"SESSION_END"}');
  expect((await scan()).stats.incompleteSnapshots).toBeFalsy();
  await fixture(id, [{ type: 'USER_INPUT', step_index: 0, created_at: base.created_at }]);
  expect((await scan()).stats.incompleteSnapshots).toBeFalsy();
});

it('retains incomplete counter protection across detach and hydrate', async () => {
  const owner = { ...main, sessionId: 's' };
  const saved: CachedLogFileSave[] = [];
  await fixture(id, [base, { ...base, step_index: 2, cache_read_tokens: undefined }]);
  expect((await scan([owner], createParsedFileMemory(), saved)).stats.incompleteSnapshots).toBe(true);
  const memory = createParsedFileMemory();
  hydrateParsedFileMemory(memory, saved);
  const result = await scan([{ ...owner, providerSessionId: '' }], memory);
  expect(result.stats.incompleteSnapshots).toBe(true);
  expect(result.entries.map(e => e.input)).toEqual([80]);
});

it('keeps each previous binding once until the owning Gugu session is deleted', async () => {
  const owner = { ...main, sessionId: 's' };
  const memory = createParsedFileMemory();
  await fixture(id, [base]);
  await scan([owner], memory);
  await fixture(child, [{ ...base, input_tokens: 7 }]);
  for (const providerSessionId of [child, '', id]) {
    const result = await scan([{ ...owner, providerSessionId }], memory);
    expect(result.entries.map(e => e.input).sort((a, b) => a - b)).toEqual([7, 80]);
  }
  expect((await scan([], memory)).entries).toHaveLength(0);
});

it('recomputes the fork prefix when a parent or earlier child step arrives late', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time } };
  const second = { ...base, step_index: 2, input_tokens: 50 };
  const third = { ...base, step_index: 3, input_tokens: 31, created_at: new Date(time + 2000).toISOString() };
  for (const lateParent of [false, true]) {
    const saved: CachedLogFileSave[] = [];
    await fixture(id, [base]);
    await fixture(child, [base, { ...second, status: lateParent ? 'DONE' : 'RUNNING' }, third]);
    await scan([main, fork], createParsedFileMemory(), saved);
    if (lateParent) await fixture(id, [base, second]);
    await fixture(child, [base, second, third]);
    const warm = createParsedFileMemory();
    hydrateParsedFileMemory(warm, saved);
    const result = await scan([main, fork], warm);
    expect(result.entries).toEqual((await scan([main, fork])).entries);
    expect(result.entries.map(e => e.input)).toEqual([80, 50, 31]);
  }
});

it('recognizes a corrected subsecond copy in the SQLite creation second', async () => {
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs: time } };
  const subsecond = { ...base, created_at: new Date(time + 500).toISOString() };
  await fixture(id, [subsecond]);
  await fixture(child, [{ ...subsecond, input_tokens: 60 }, { ...base, step_index: 2, created_at: new Date(time + 1500).toISOString() }]);
  expect((await scan([main, fork])).entries.map(e => e.input)).toEqual([80, 80]);
});

it('reads second-precision timestamps and explicit zero cache from a redacted agy 1.5.9 record', async () => {
  // Numeric fields and timestamp from https://github.com/gaia-research/skill-cost/issues/13
  await fixture(id, [{ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE',
    created_at: '2026-11-15T21:39:54Z', input_tokens: 10794, cache_read_tokens: 0, output_tokens: 276 }]);
  const { entries } = await scan();
  expect(entries).toMatchObject([{ ts: Date.UTC(2026, 10, 15, 21, 39, 54),
    input: 10794, cacheRead: 0, cacheWrite: 0, output: 276 }]);
});

it.each([
  { createdMs: time, stamp: base.created_at, total: 81, childSteps: 1 },
  { createdMs: time, stamp: new Date(time + 600).toISOString(), total: 81, childSteps: 1 },
  { createdMs: time + 100, stamp: new Date(time + 600).toISOString(), total: 112, childSteps: 2 },
])('counts a fork at $createdMs with matching step timestamps $stamp once within its precision', async ({
  createdMs, stamp, total, childSteps,
}) => {
  // Within the fork second, matching index and timestamp cannot distinguish a corrected copy
  // from a new request. Count once even if that loses 31 tokens. A precise earlier fork keeps both.
  const fork = { ...main, providerSessionId: child, fork: { parent: id, createdMs } };
  const prior = { ...base, created_at: new Date(time - 86400000).toISOString(), input_tokens: 70, output_tokens: 10 };
  const parentStep = { ...prior, step_index: 2, created_at: stamp, input_tokens: 20 };
  const childStep = { ...parentStep, input_tokens: 1 };
  const fresh = { ...childStep, step_index: 3, created_at: new Date(time + 1000).toISOString() };
  await fixture(id, [prior, parentStep]);
  await fixture(child, [prior, childStep, fresh]);
  const { entries } = await scan([main, fork]);
  expect(entries.filter(e => e.ts < time)).toHaveLength(1);
  const own = entries.filter(e => e.providerSessionId === child);
  expect(own).toHaveLength(childSteps);
  expect(own.at(-1)?.ts).toBe(time + 1000);
  expect(entries.filter(e => e.ts >= time).reduce((sum, e) =>
    sum + e.input + e.output + e.cacheRead + e.cacheWrite, 0)).toBe(total);
});

it('tracks both export timestamps and accepts a valid alternate next to a user-only stub', async () => {
  const primary = await fixture(id, [{ type: 'USER_INPUT', step_index: 0 }]);
  await fixture(id, [base, { ...base, step_index: 2 }], 'antigravity-acp');
  expect((await scan()).entries).toHaveLength(2);
  await fixture(id, [base]);
  const old = new Date(Date.now() - 60_000);
  await utimes(primary, old, old);
  const memory = createParsedFileMemory();
  expect((await scan([main], memory)).entries).toHaveLength(2);
  await fixture(id, [base], 'antigravity-acp');
  for (let n = 0; n < 2; n++) expect((await scan([main], memory)).entries).toHaveLength(2);
});
