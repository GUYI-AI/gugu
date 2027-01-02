import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { retireClaudeAccounts } from './claude-retired-accounts';

let directory: string | undefined;
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

it('deletes the copied sign-ins and their keychain items, and keeps the conversations', async () => {
  directory = await mkdtemp(join(tmpdir(), 'claude-retired-'));
  const root = join(directory, 'work', '.claude');
  await mkdir(join(root, 'projects'), { recursive: true });
  await mkdir(join(directory, 'unrecognized-sign-ins'));
  await writeFile(join(root, '.credentials.json'), 'made-up');
  await writeFile(join(root, 'projects', 's.jsonl'), 'older');
  await writeFile(join(directory, 'managed-live-account.json'), '{}');
  const asked: string[][] = [];
  expect(await retireClaudeAccounts(directory, 'darwin', async (args) => { asked.push(args); throw Object.assign(new Error('no such item'), { code: 44 }); })).toEqual([]);
  expect(asked).toEqual([['delete-generic-password', '-s', `Claude Code-credentials-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`]]);
  expect(await readdir(directory)).toEqual(['work']);
  expect(await readdir(root)).toEqual(['projects']);
  expect(await readdir(join(root, 'projects'))).toEqual(['s.jsonl']);
});

it('reports a keychain item it could not delete without repeating the failure, and deletes the file all the same', async () => {
  directory = await mkdtemp(join(tmpdir(), 'claude-retired-'));
  for (const name of ['locked', 'slow', 'missing-tool']) {
    await mkdir(join(directory, name, '.claude'), { recursive: true });
    await writeFile(join(directory, name, '.claude', '.credentials.json'), 'made-up');
  }
  const failures: Record<number, object> = { 0: { code: 36 }, 1: { code: null, killed: true }, 2: { code: 'ENOENT' } };
  let asked = 0;
  const left = await retireClaudeAccounts(directory, 'darwin', async () => { throw Object.assign(new Error(`made-up ${directory}`), failures[asked++]); });
  expect(left.sort()).toEqual(['did not run', 'exit 36', 'timed out']);
  for (const name of ['locked', 'slow', 'missing-tool']) expect(await readdir(join(directory, name, '.claude'))).toEqual([]);
});

it('has nothing to do where no account was ever added', async () => {
  await retireClaudeAccounts(join(tmpdir(), 'gugu-no-such-directory'), 'linux');
});
