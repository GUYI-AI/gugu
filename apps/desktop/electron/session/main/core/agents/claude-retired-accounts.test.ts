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
  await retireClaudeAccounts(directory, 'darwin', async (args) => { asked.push(args); throw new Error('no such item'); });
  expect(asked).toEqual([['delete-generic-password', '-s', `Claude Code-credentials-${createHash('sha256').update(root).digest('hex').slice(0, 8)}`]]);
  expect(await readdir(directory)).toEqual(['work']);
  expect(await readdir(root)).toEqual(['projects']);
  expect(await readdir(join(root, 'projects'))).toEqual(['s.jsonl']);
});

it('has nothing to do where no account was ever added', async () => {
  await retireClaudeAccounts(join(tmpdir(), 'gugu-no-such-directory'), 'linux');
});
