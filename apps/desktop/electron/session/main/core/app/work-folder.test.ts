import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ensureWorkFolder } from './work-folder';

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'gugu-work-folder-')); });
afterEach(() => rm(home, { recursive: true, force: true }));

it('makes the folder once and keeps what is in it', async () => {
  const folder = await ensureWorkFolder(home);
  expect(folder).toBe(join(home, 'Gugu'));
  await writeFile(join(folder, 'notes.md'), 'mine');
  expect(await ensureWorkFolder(home)).toBe(folder);
  expect(await readFile(join(folder, 'notes.md'), 'utf8')).toBe('mine');
});

it('fails when a file has the name, and leaves the file', async () => {
  await writeFile(join(home, 'Gugu'), 'a file');
  await expect(ensureWorkFolder(home)).rejects.toThrow();
  expect((await stat(join(home, 'Gugu'))).isFile()).toBe(true);
});
