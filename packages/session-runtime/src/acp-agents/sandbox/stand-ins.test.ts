import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string, project: string, record: string;
let standIns: typeof import('@gugu/core/local/files/standIns');
/** Another process of Gugu, of an account with a record of its own. */
async function gugu(account: string) {
  const source = fileURLToPath(new URL('../../../../core/src/local/files/standIns.ts', import.meta.url));
  const script = join(root, `${account}.mjs`);
  await writeFile(script, `import { holdStandIns, clearStandIns } from ${JSON.stringify(source)};
    let mine; process.on('message', async ([what, record, project, paths]) => {
      try {
        if (what === 'hold') mine = await holdStandIns(record, project, paths);
        if (what === 'release') await mine.release();
        if (what === 'clear') await clearStandIns(record);
        process.send(mine?.kept ?? []);
      } catch (error) { process.send(String(error)); }
    });`);
  const child = fork(script, { execArgv: ['--no-warnings'] });
  const own = join(root, account, 'stand-ins.json');
  children.push(child);
  return {
    own,
    ask: async (what: 'hold' | 'release' | 'clear', paths: string[] = []) => { child.send([what, own, project, paths]); return (await once(child, 'message'))[0] as unknown; },
    kill: async () => { child.kill('SIGKILL'); await once(child, 'exit'); },
  };
}
const children: ReturnType<typeof fork>[] = [];
const at = (...names: string[]) => names.map((name) => join(project, name));
const NAMES = ['.claude', '.codex', '.agents', '.mcp.json'];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'stand-ins-')));
  [project, record] = [join(root, 'project'), join(root, 'gugu/sandbox-homes/stand-ins.json')];
  await mkdir(project);
  standIns = await import('@gugu/core/local/files/standIns');
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'linux')('stand-ins for what a project lacks', () => {
  it('are there while the sandbox runs, empty folders, and gone with it', async () => {
    const { kept, release } = await standIns.holdStandIns(record, project, at(...NAMES));
    expect(kept).toEqual(at(...NAMES));
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await release();
    expect(await readdir(project)).toEqual([]);
    expect(JSON.parse(await readFile(record, 'utf8'))).toEqual([]);
  });

  it('never take the place of what the person has, and an empty folder of theirs stays, also after Gugu was killed', async () => {
    await mkdir(at('.claude')[0]!);
    await mkdir(at('.git')[0]!);
    const { kept, release } = await standIns.holdStandIns(record, project, at('.claude', '.codex', '.git'));
    expect(kept).toEqual(at('.claude', '.codex', '.git'));
    await release();
    expect((await readdir(project)).sort()).toEqual(['.claude', '.git']);
    const killed = await gugu('killed');
    await killed.ask('hold', at('.claude', '.codex', '.git'));
    await killed.kill();
    expect((await readdir(project)).sort()).toEqual(['.claude', '.codex', '.git']);
    await standIns.clearStandIns(killed.own);
    expect((await readdir(project)).sort()).toEqual(['.claude', '.git']);
  });

  it('stay for a second sandbox on the project when the first ends, whichever made them', async () => {
    const first = await standIns.holdStandIns(record, project, at(...NAMES));
    const second = await standIns.holdStandIns(record, project, at(...NAMES));
    expect(second.kept).toEqual(first.kept);
    await first.release();
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    // Ending twice counts once.
    await first.release();
    const third = await standIns.holdStandIns(record, project, at(...NAMES));
    await second.release();
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await third.release();
    expect(await readdir(project)).toEqual([]);
  });

  it('one that ends while another starts leaves that one with all of them', async () => {
    const first = await standIns.holdStandIns(record, project, at(...NAMES));
    const [, second] = await Promise.all([first.release(), standIns.holdStandIns(record, project, at(...NAMES))]);
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await second.release();
    expect(await readdir(project)).toEqual([]);
  });

  it('left by a killed Gugu go at the next start, but not what has been put in one, nor any without the record', async () => {
    const [first, second] = [await gugu('first'), await gugu('second')];
    await first.ask('hold', at(...NAMES));
    await first.kill();
    await writeFile(join(at('.claude')[0]!, 'settings.json'), '{}');
    await standIns.clearStandIns(first.own);
    expect(await readdir(project)).toEqual(['.claude']);
    await second.ask('hold', at('.codex'));
    await second.kill();
    await rm(second.own);
    await standIns.clearStandIns(second.own);
    expect((await readdir(project)).sort()).toEqual(['.claude', '.codex']);
  });

  it('made by one account stay for the sandbox of another: when it ends, and when its Gugu starts again', async () => {
    const [a, b] = [await gugu('a'), await gugu('b')];
    expect(await a.ask('hold', at(...NAMES))).toEqual(at(...NAMES));
    // B has found them there. It has mounted nothing yet, and never does here.
    expect(await b.ask('hold', at(...NAMES))).toEqual(at(...NAMES));
    await a.ask('release');
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await a.ask('clear');
    expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    await b.ask('release');
    await a.ask('clear');
    expect(await readdir(project)).toEqual([]);
  });

  it('of two accounts that start and end at the same moment, none is missing under a sandbox that has started', async () => {
    const [a, b] = [await gugu('a'), await gugu('b')];
    for (let round = 0; round < 15; round += 1) {
      await a.ask('hold', at(...NAMES));
      await Promise.all([a.ask('release'), b.ask('hold', at(...NAMES))]);
      expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
      await b.ask('release');
      await a.ask('clear');
      expect(await readdir(project)).toEqual([]);
    }
  });

  describe('when Gugu was killed and its sandbox runs on', () => {
    /** What the system says is mounted, for one process. */
    const system = async (mountinfo: string | null) => {
      const proc = join(root, 'proc');
      await mkdir(join(proc, '41'), { recursive: true });
      // One that has ended has no list any more.
      await mkdir(join(proc, '42'));
      if (mountinfo === null) await mkdir(join(proc, '41/mountinfo'));
      else await writeFile(join(proc, '41/mountinfo'), mountinfo);
      return proc;
    };
    const mounted = (path: string) => `31 1 8:1 / / rw - ext4 /dev/sda rw\n96 31 8:1 /in/the/disk ${path.replace(/[ \t\n\\]/g, (one) => `\\${one.charCodeAt(0).toString(8).padStart(3, '0')}`)} ro,nosuid - ext4 /dev/sda rw\n`;
    const leave = async () => { const killed = await gugu('killed'); await killed.ask('hold', at(...NAMES)); await killed.kill(); return killed.own; };

    it.each(['project', 'my project', '项目 一', 'back\\slash'])('what it has mounted stays, in a folder called %s', async (name) => {
      project = join(root, 'in', name);
      await mkdir(project, { recursive: true });
      const own = await leave();
      await standIns.clearStandIns(own, await system(mounted(at('.codex')[0]!)));
      expect(await readdir(project)).toEqual(['.codex']);
      await standIns.clearStandIns(own);
      expect(await readdir(project)).toEqual([]);
    });

    it('all stay while the mounts of one process cannot be read', async () => {
      const own = await leave();
      await standIns.clearStandIns(own, await system(null));
      expect((await readdir(project)).sort()).toEqual([...NAMES].sort());
    });
  });

  it('inside a repository are files git reads as its own defaults', async () => {
    await mkdir(join(project, '.git'));
    await writeFile(join(project, '.git/config'), '[core]');
    const paths = at('.git/hooks', '.git/config', '.git/commondir', '.git/config.worktree');
    const { kept, release } = await standIns.holdStandIns(record, project, paths);
    expect(kept).toEqual(paths);
    expect(await readFile(paths[2]!, 'utf8')).toBe('.');
    expect(await readFile(paths[3]!, 'utf8')).toBe('');
    // One that says something else by now is not ours any more.
    await writeFile(paths[2]!, '../elsewhere');
    await release();
    expect((await readdir(join(project, '.git'))).sort()).toEqual(['commondir', 'config']);
  });

  it('for worktrees and submodules let the person add one meanwhile, and it stays', async () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe' });
    for (const folder of [project, join(root, 'lib')]) { git(root, 'init', '-q', folder); git(folder, 'commit', '-q', '--allow-empty', '-m', 'one'); }
    const { release } = await standIns.holdStandIns(record, project, at('.git/worktrees', '.git/modules'));
    git(project, 'worktree', 'add', '-q', join(root, 'w'));
    git(project, 'submodule', 'add', '-q', join(root, 'lib'), 'sub');
    await release();
    git(join(root, 'w'), 'status');
    git(join(project, 'sub'), 'status');
    expect((await readdir(join(project, '.git'))).filter((name) => ['worktrees', 'modules'].includes(name))).toHaveLength(2);
  });

  it('for a file in a folder that is missing too are that folder, for every sandbox', async () => {
    const [file] = at('tools/clean.sh');
    const first = await standIns.holdStandIns(record, project, [file!]);
    const second = await standIns.holdStandIns(record, project, [file!, ...at('tools/other.sh')]);
    expect([first.kept, second.kept]).toEqual([at('tools'), at('tools')]);
    await first.release();
    expect(existsSync(at('tools')[0]!)).toBe(true);
    await second.release();
    expect(await readdir(project)).toEqual([]);
  });
});
