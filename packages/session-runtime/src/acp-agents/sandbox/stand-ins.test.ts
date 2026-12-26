import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let root: string, project: string, record: string;
let standIns: typeof import('@gugu/core/local/files/standIns');
/** Another process of Gugu: it knows what the last one wrote down, and nothing else. */
const startGugu = async () => { vi.resetModules(); standIns = await import('@gugu/core/local/files/standIns'); };
const at = (...names: string[]) => names.map((name) => join(project, name));
const NAMES = ['.claude', '.codex', '.agents', '.mcp.json'];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'stand-ins-')));
  [project, record] = [join(root, 'project'), join(root, 'gugu/sandbox-homes/stand-ins.json')];
  await mkdir(project);
  await startGugu();
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('stand-ins for what a project lacks', () => {
  it('are there while the sandbox runs, empty folders, and gone with it', async () => {
    const { kept, release } = await standIns.holdStandIns(record, at(...NAMES));
    expect(kept).toEqual(at(...NAMES));
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await release();
    expect(await readdir(project)).toEqual([]);
    expect(JSON.parse(await readFile(record, 'utf8'))).toEqual([]);
  });

  it('never take the place of what the person has, and an empty folder of theirs stays, also after Gugu was killed', async () => {
    await mkdir(at('.claude')[0]!);
    await mkdir(at('.git')[0]!);
    const { kept, release } = await standIns.holdStandIns(record, at('.claude', '.codex', '.git'));
    expect(kept).toEqual(at('.claude', '.codex', '.git'));
    await release();
    expect((await readdir(project)).sort()).toEqual(['.claude', '.git']);
    await standIns.holdStandIns(record, at('.claude', '.codex', '.git'));
    await startGugu();
    await standIns.clearStandIns(record);
    expect((await readdir(project)).sort()).toEqual(['.claude', '.git']);
  });

  it('stay for a second sandbox on the project when the first ends, whichever made them', async () => {
    const first = await standIns.holdStandIns(record, at(...NAMES));
    const second = await standIns.holdStandIns(record, at(...NAMES));
    expect(second.kept).toEqual(first.kept);
    await first.release();
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    // Ending twice counts once.
    await first.release();
    const third = await standIns.holdStandIns(record, at(...NAMES));
    await second.release();
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await third.release();
    expect(await readdir(project)).toEqual([]);
  });

  it('one that ends while another starts leaves that one with all of them', async () => {
    const first = await standIns.holdStandIns(record, at(...NAMES));
    const [, second] = await Promise.all([first.release(), standIns.holdStandIns(record, at(...NAMES))]);
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await second.release();
    expect(await readdir(project)).toEqual([]);
  });

  it('left by a killed Gugu go at the next start, but not what has been put in one, nor any without the record', async () => {
    await standIns.holdStandIns(record, at(...NAMES));
    await writeFile(join(at('.claude')[0]!, 'settings.json'), '{}');
    await startGugu();
    await standIns.clearStandIns(record);
    expect(await readdir(project)).toEqual(['.claude']);
    await standIns.holdStandIns(record, at('.codex'));
    await rm(record);
    await startGugu();
    await standIns.clearStandIns(record);
    expect((await readdir(project)).sort()).toEqual(['.claude', '.codex']);
  });

  it('inside a repository are files git reads as its own defaults', async () => {
    await mkdir(join(project, '.git'));
    await writeFile(join(project, '.git/config'), '[core]');
    const paths = at('.git/hooks', '.git/config', '.git/commondir', '.git/config.worktree');
    const { kept, release } = await standIns.holdStandIns(record, paths);
    expect(kept).toEqual(paths);
    expect(await readFile(paths[2]!, 'utf8')).toBe('.');
    expect(await readFile(paths[3]!, 'utf8')).toBe('');
    // One that says something else by now is not ours any more.
    await writeFile(paths[2]!, '../elsewhere');
    await release();
    expect((await readdir(join(project, '.git'))).sort()).toEqual(['commondir', 'config']);
  });

  it('for a file in a folder that is missing too are that folder, for every sandbox', async () => {
    const [file] = at('tools/clean.sh');
    const first = await standIns.holdStandIns(record, [file!]);
    const second = await standIns.holdStandIns(record, [file!, ...at('tools/other.sh')]);
    expect([first.kept, second.kept]).toEqual([at('tools'), at('tools')]);
    await first.release();
    expect(existsSync(at('tools')[0]!)).toBe(true);
    await second.release();
    expect(await readdir(project)).toEqual([]);
  });
});
