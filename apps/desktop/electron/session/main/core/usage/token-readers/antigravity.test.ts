import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { foldTokenEntries } from '../token-fold';
import { collectTokenEntries, createParsedFileMemory, type TokenSession } from '../token-scan';
import { antigravityTokenReader } from './antigravity';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'local-usage-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const parent = '11111111-1111-1111-1111-111111111111';
const child = '22222222-2222-2222-2222-222222222222';
const step = { type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 1, created_at: '2026-10-13T19:52:43Z',
  input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 };
const session = (id: string): TokenSession => ({ provider: 'antigravity', providerSessionId: id });

async function transcript(id: string, rows: unknown[], product = 'antigravity-acp') {
  const dir = join(root, product, 'brain', id, '.system_generated', 'logs');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'transcript_full.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return join(dir, 'transcript_full.jsonl');
}

async function total(sessions: TokenSession[], memory = createParsedFileMemory(), errors: unknown[] = []) {
  const { entries } = await collectTokenEntries({ providerSessions: sessions, memory, readers: [antigravityTokenReader],
    rootsByProvider: { antigravity: [root] }, onSave: () => {}, onFileError: (_, error) => errors.push(error) });
  return foldTokenEntries(entries).reduce((sum, row) => sum + row.input + row.output + row.cacheRead + row.cacheWrite, 0);
}

it('counts the last finished write of each step, in either product folder', async () => {
  await transcript(parent, [{ ...step, status: 'RUNNING' }, step, { ...step, input_tokens: 20 }], 'antigravity-cli');
  expect(await total([session(parent)])).toBe(25);
});

it('takes no counters as nothing to count: older steps and unbound sessions leave the rest intact', async () => {
  const { input_tokens: _i, output_tokens: _o, cache_read_tokens: _c, ...uncounted } = step;
  await transcript(parent, [uncounted, { ...step, step_index: 2 }]);
  const errors: unknown[] = [];
  expect(await total([session(parent), session(child)], createParsedFileMemory(), errors)).toBe(15);
  expect(errors).toEqual([]);
});

it('keeps what it last read of a record it cannot read, and follows a rewrite once it can', async () => {
  const path = await transcript(parent, [step]);
  const memory = createParsedFileMemory();
  expect(await total([session(parent)], memory)).toBe(15);
  const locate = antigravityTokenReader.read;
  antigravityTokenReader.read = async () => { throw new Error('busy'); };
  const errors: unknown[] = [];
  try { expect(await total([session(parent)], memory, errors)).toBe(15); }
  finally { antigravityTokenReader.read = locate; }
  expect(errors).toHaveLength(1);
  await writeFile(path, JSON.stringify({ ...step, input_tokens: 1 }) + '\n');
  expect(await total([session(parent)], memory)).toBe(6);
});

it('counts a request once wherever its step was copied, and separate requests of the same second twice', async () => {
  await transcript(parent, [{ ...step, response_id: 'a', model: 'gemini-x' }]);
  await transcript(child, [{ ...step, response_id: 'a', model: 'gemini-x' }, { ...step, step_index: 2, response_id: 'b' }]);
  expect(await total([session(parent), session(child)])).toBe(30);
  await transcript(child, [{ ...step, response_id: 'c' }]);
  expect(await total([session(parent), session(child)])).toBe(30);
});

it('without a request id, takes only an identical step as a copy', async () => {
  await transcript(parent, [step]);
  await transcript(child, [step, { ...step, step_index: 2 }]);
  expect(await total([session(parent), session(child)])).toBe(30);
});

it('tells apart same-second steps that differ only in cache writes', async () => {
  await transcript(parent, [step]);
  await transcript(child, [{ ...step, cache_write_tokens: 7 }]);
  expect(await total([session(parent), session(child)])).toBe(37);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'fails the scan, not counts zero, when a record cannot even be looked for', async () => {
    const path = await transcript(parent, [step]);
    const dir = join(path, '..');
    await chmod(dir, 0o000);
    try { await expect(total([session(parent)])).rejects.toThrow(/EACCES/); }
    finally { await chmod(dir, 0o700); }
  });
