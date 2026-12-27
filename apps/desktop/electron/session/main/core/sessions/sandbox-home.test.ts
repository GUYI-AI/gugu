import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('takes away a link put in place of the folder, and touches nothing behind it', async () => {
    const config = await prepareSandboxHome('one', bring());
    const outside = join(root, 'outside');
    await write(join(outside, 'CLAUDE.md'), 'mine');
    await write(join(outside, 'skills/mine/SKILL.md'), 'mine');
    await rm(config, { recursive: true });
    await symlink(outside, config);
    await prepareSandboxHome('one', bring());
    expect((await lstat(config)).isDirectory()).toBe(true);
    expect(await readFile(join(outside, 'CLAUDE.md'), 'utf8')).toBe('mine');
    expect(await readFile(join(outside, 'skills/mine/SKILL.md'), 'utf8')).toBe('mine');
  });

  it('has nothing under the name the box may not write, whatever was left there', async () => {
    const config = await prepareSandboxHome('one', bring());
    await symlink(shared, join(config, '.kept'));
    await prepareSandboxHome('one', bring());
    expect(await readdir(config)).not.toContain('.kept');
    expect(await readFile(join(shared, 'CLAUDE.md'), 'utf8')).toBe('be kind');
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

  it('of a fork starts with its source\'s records, ordinary files only', async () => {
    const source = await prepareSandboxHome('source', bring());
    await write(join(source, 'projects/p/a.jsonl'), 'said');
    await write(join(root, 'secret'), 'secret');
    await symlink(join(root, 'secret'), join(source, 'projects/p/b.jsonl'));
    // An earlier start was cut off while it copied.
    const config = sandboxConfigRoot('fork');
    await write(join(config, 'projects/p/half.jsonl'), 'sa');
    await prepareSandboxHome('fork', bring(), { source: 'source', records: ['projects', 'todos'] });
    expect((await readdir(config)).sort()).toEqual(['CLAUDE.md', 'projects', 'skills']);
    expect(await readdir(join(config, 'projects/p'))).toEqual(['a.jsonl']);
    expect(await readFile(join(config, 'projects/p/a.jsonl'), 'utf8')).toBe('said');
  });

  it.each([
    ['the folder of its records', async (source: string) => symlink(join(root, 'outside'), join(source, 'projects'))],
    ['a folder in them', async (source: string) => { await mkdir(join(source, 'projects')); await symlink(join(root, 'outside'), join(source, 'projects/p')); }],
  ])('of a fork takes nothing, not even names, from behind a link in the place of %s', async (_what, change) => {
    const source = await prepareSandboxHome('source', bring());
    await write(join(root, 'outside/named/a.jsonl'), 'secret');
    await change(source);
    const config = await prepareSandboxHome('fork', bring(), { source: 'source', records: ['projects'] });
    expect((await readdir(config, { recursive: true })).filter((name) => /named|a\.jsonl|projects.p/.test(name))).toEqual([]);
  });

  it('takes no name that is not a session id', () => {
    for (const id of ['', '..', 'a/b']) expect(() => sandboxConfigRoot(id)).toThrow('Not a session id');
  });
});
