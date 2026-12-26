import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openRecord } from '@gugu/core/local/files/openChecked';
import { dropSandboxHome, prepareSandboxHome, sandboxConfigRoot } from './sandbox-home';

let root: string, shared: string;
const bring = () => ['CLAUDE.md', 'skills'].map((name) => join(shared, name));
const write = async (file: string, text = '') => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); };

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-home-')));
  vi.stubEnv('GUGU_HOME', join(root, 'gugu'));
  shared = join(root, 'shared');
  await write(join(shared, 'CLAUDE.md'), 'be kind');
  await write(join(shared, 'skills/mine/SKILL.md'), 'mine');
  await write(join(shared, 'skills/.system/SKILL.md'), 'the engine\'s own');
  await write(join(shared, 'settings.json'), '{"hooks":{}}');
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('a sandboxed session\'s config folder', () => {
  it('is its own, with the person\'s skills and instructions as links and none of their settings', async () => {
    const config = await prepareSandboxHome('one', bring());
    expect(config).toBe(join(root, 'gugu/sandbox-homes/one/config'));
    expect((await readdir(config)).sort()).toEqual(['CLAUDE.md', 'skills']);
    expect(await readFile(join(config, 'CLAUDE.md'), 'utf8')).toBe('be kind');
    // A real folder of links: what the engine adds beside them stays here.
    expect((await lstat(join(config, 'skills'))).isDirectory()).toBe(true);
    expect(await readdir(join(config, 'skills'))).toEqual(['mine']);
    expect(await readlink(join(config, 'skills/mine'))).toBe(join(shared, 'skills/mine'));
    expect(await prepareSandboxHome('two', bring())).not.toBe(config);
  });

  it('keeps what the engine wrote from one start to the next, and follows the person\'s skills', async () => {
    const config = await prepareSandboxHome('one', bring());
    await write(join(config, 'projects/p/a.jsonl'), 'said');
    await rm(join(shared, 'CLAUDE.md'));
    await write(join(shared, 'skills/new/SKILL.md'));
    await prepareSandboxHome('one', bring());
    expect((await readdir(config)).sort()).toEqual(['projects', 'skills']);
    expect((await readdir(join(config, 'skills'))).sort()).toEqual(['mine', 'new']);
    expect(await readFile(join(config, 'projects/p/a.jsonl'), 'utf8')).toBe('said');
  });

  it('changes nothing behind a link put in its place', async () => {
    const config = await prepareSandboxHome('one', bring());
    const outside = join(root, 'outside');
    await write(join(outside, 'kept'), 'kept');
    await rm(join(config, 'skills'), { recursive: true });
    await symlink(outside, join(config, 'skills'));
    await prepareSandboxHome('one', bring());
    expect(await readdir(outside)).toEqual(['kept']);
    expect(await readdir(join(config, 'skills'))).toEqual(['mine']);
    await symlink(outside, join(config, 'more'));
    await dropSandboxHome('one');
    expect(await readdir(outside)).toEqual(['kept']);
    expect(await readdir(join(root, 'gugu/sandbox-homes'))).toEqual([]);
    await dropSandboxHome('never-was');
  });

  it('of a fork starts with its source\'s records, ordinary files only, and never with half of them', async () => {
    const source = await prepareSandboxHome('source', bring());
    await write(join(source, 'projects/p/a.jsonl'), 'said');
    await write(join(root, 'secret'), 'secret');
    await symlink(join(root, 'secret'), join(source, 'projects/p/b.jsonl'));
    // An earlier start was cut off while it copied.
    const config = sandboxConfigRoot('fork');
    await write(join(dirname(config), 'next/projects/p/a.jsonl'), 'sa');
    await prepareSandboxHome('fork', bring(), { source: 'source', records: ['projects', 'todos'] });
    expect((await readdir(config)).sort()).toEqual(['CLAUDE.md', 'projects', 'skills']);
    expect(await readdir(join(config, 'projects/p'))).toEqual(['a.jsonl']);
    expect(await readFile(join(config, 'projects/p/a.jsonl'), 'utf8')).toBe('said');
    expect(await readdir(dirname(config))).toEqual(['config']);
  });

  it('takes no name that is not a session id', () => {
    for (const id of ['', '..', 'a/b']) expect(() => sandboxConfigRoot(id)).toThrow('Not a session id');
  });
});

describe('openRecord', () => {
  let config: string, record: string;
  beforeEach(async () => {
    config = await prepareSandboxHome('one', []);
    record = join(config, 'projects/p/a.jsonl');
    await write(record, 'said');
    await write(join(root, 'outside/a.jsonl'), 'secret');
  });
  const read = async (path: string) => { const file = await openRecord(path); try { return await file.readFile('utf8'); } finally { await file.close(); } };

  it('reads a record in the session\'s own folder, and any record outside such folders as before', async () => {
    expect(await read(record)).toBe('said');
    await symlink(join(root, 'outside/a.jsonl'), join(root, 'link'));
    expect(await read(join(root, 'link'))).toBe('secret');
  });

  it.each([
    ['a link in its place', async () => { await rm(record); await symlink(join(root, 'outside/a.jsonl'), record); }],
    ['a link in the place of its folder', async () => { await rename(dirname(record), join(config, 'moved')); await symlink(join(root, 'outside'), dirname(record)); }],
    ['a pipe', async () => { await rm(record); execFileSync('mkfifo', [record]); }],
    ['a folder', async () => { await rm(record); await mkdir(record); }],
    ['a file no engine writes that large', async () => { await truncate(record, 257 * 1024 * 1024); }],
  ])('takes %s for no record', async (_what, change) => {
    await change();
    await expect(openRecord(record)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('is not led out by a folder of the same name made inside', async () => {
    await mkdir(join(config, 'sandbox-homes'));
    await symlink(join(root, 'outside'), join(config, 'sandbox-homes/x'));
    await expect(openRecord(join(config, 'sandbox-homes/x/a.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
