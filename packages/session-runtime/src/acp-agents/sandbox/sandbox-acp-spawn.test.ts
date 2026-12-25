import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import { sandboxAcpSpawn, type SrtLoader } from './sandbox-acp-spawn';

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-spawn-test-')));
  await writeFile(join(root, 'bridge.js'), '');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const launch = (): AgentHostAcpSpawn => ({
  command: process.execPath,
  args: [join(root, 'bridge.js'), "it's"],
  env: { PATH: '/usr/bin', ANTHROPIC_BASE_URL: 'http://127.0.0.1:34201/relay/abc' },
  cwd: join(root, 'project'),
});

async function sandboxPlan(): Promise<AgentSandboxPlan> {
  const tmp = join(root, 'tmp');
  const handed = join(root, 'handed');
  await mkdir(tmp);
  await mkdir(handed);
  return {
    write: [join(root, 'project'), join(root, 'config'), tmp],
    read: [handed, join(root, 'packages')],
    keep: [join(root, 'project/.git/hooks')],
    hide: [join(root, 'config/auth.json')],
    loopback: ['127.0.0.1:34201'],
    tmp,
    handed,
    tmpEnv: ['CLAUDE_CODE_TMPDIR'],
  };
}

function fakeSrt(errors: string[] = [], wrapped = ['/usr/bin/env', '--']) {
  const srt = {
    isSupportedPlatform: vi.fn(() => true),
    checkDependencies: vi.fn(() => ({ errors, warnings: [] })),
    initialize: vi.fn(async () => {}),
    registerCommandNetworkLists: vi.fn(),
    unregisterCommandNetworkLists: vi.fn(),
    getLinuxHttpSocketPath: vi.fn(() => join(root, 'http.sock')),
    getLinuxSocksSocketPath: vi.fn(() => undefined),
    cleanupAfterCommand: vi.fn(),
    wrapWithSandboxArgv: vi.fn(async (command: string) => ({ argv: [...wrapped, '/bin/sh', '-c', command], env: {} })),
  };
  const load: SrtLoader = vi.fn(async () => srt as never);
  return { srt, load };
}

describe('sandboxAcpSpawn', () => {
  it('with the sandbox off returns the very launch it was given and never loads srt', async () => {
    const spawn = launch();
    const before = structuredClone(spawn);
    const { load } = fakeSrt();
    const result = await sandboxAcpSpawn(spawn, undefined, createScope(), load);
    expect(result).toBe(spawn);
    expect(result).toEqual(before);
    expect(load).not.toHaveBeenCalled();
  });

  // Before the next case: srt is started once per process, and a failed start is not kept.
  it('fails the launch when the computer lacks what the sandbox needs', async () => {
    const { srt, load } = fakeSrt(['bubblewrap (bwrap) not installed']);
    await expect(sandboxAcpSpawn(launch(), await sandboxPlan(), createScope(), load)).rejects.toThrow('bubblewrap');
    expect(srt.wrapWithSandboxArgv).not.toHaveBeenCalled();
  });

  it('says the computer cannot run a sandbox when a first try fails, as in a container', async () => {
    const { load } = fakeSrt([], ['/bin/sh', '-c', 'echo "cannot mount proc" >&2; exit 1']);
    await expect(sandboxAcpSpawn(launch(), await sandboxPlan(), createScope(), load)).rejects.toThrow(/不让程序建立沙盒[^]*容器[^]*cannot mount proc/);
  });

  it('gives srt the plan as it is, and cleans up with the session', async () => {
    const { srt, load } = fakeSrt();
    const scope = createScope();
    const plan = await sandboxPlan();
    await mkdir(join(root, 'project/.git/hooks'), { recursive: true });
    const spawn = { ...launch(), release: vi.fn() };
    const result = await sandboxAcpSpawn(spawn, plan, scope, load);

    expect(result.command).toBe('/usr/bin/env');
    expect(result.cwd).toBe(spawn.cwd);
    expect(result.env).toBe(spawn.env);
    expect(result.args.at(-1)).toBe(`exec env 'TMPDIR=${plan.tmp}' 'CLAUDE_CODE_TMPDIR=${plan.tmp}' 'NO_PROXY=' 'no_proxy=' 'GIT_CONFIG_GLOBAL=${plan.handed}/gitconfig' `
      + `'${process.execPath}' '${root}/bridge.js' 'it'\\''s'`);

    const [commandId, lists] = srt.registerCommandNetworkLists.mock.calls[0]!;
    expect(lists).toEqual({ allowedDomains: ['127.0.0.1:34201'] });
    const { filesystem, credentials } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as {
      filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
      credentials: unknown;
    };
    expect(filesystem.allowWrite).toEqual(plan.write);
    expect(filesystem.denyWrite).toEqual([join(root, 'project/.git/hooks')]);
    expect(filesystem.denyRead).toContain(tmpdir());
    // Everything at the top of the disk but the system's own folders, whatever it is called there.
    const top = (await readdir('/')).map((name) => `/${name}`);
    expect(top.filter((path) => !filesystem.denyRead.includes(path) && !/^\/(\.|s?bin$|lib|usr$|etc$|opt$|nix$|snap$|dev$|proc$|sys$|System$|Library$|Applications$|private$|cores$)/.test(path)
      && !(process.platform === 'darwin' && ['/var', '/run'].includes(path)))).toEqual([]);
    for (const needed of ['/usr', '/etc']) expect(filesystem.denyRead).not.toContain(needed);
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([...plan.write, ...plan.read, join(root, 'http.sock')]));
    expect(credentials).toEqual({ files: [{ path: plan.hide[0], mode: 'deny' }] });

    result.release?.();
    expect(spawn.release).toHaveBeenCalledOnce();
    expect(srt.cleanupAfterCommand).toHaveBeenCalledTimes(2); // the trial at start, and this launch
    await scope.dispose();
    expect(srt.unregisterCommandNetworkLists).toHaveBeenCalledWith(commandId);
    await expect(stat(plan.tmp)).rejects.toThrow('ENOENT');
    await expect(stat(plan.handed)).rejects.toThrow('ENOENT');
  });

  it.runIf(process.platform === 'linux')('masks a missing .git redirect file, and leaves the seeded commondir for the next start to sweep', async () => {
    const plan = await sandboxPlan();
    const project = join(root, 'project');
    await mkdir(join(project, '.git'), { recursive: true });
    const commondir = join(project, '.git/commondir');
    await writeFile(commondir, '.');                       // as sandbox-plan seeds it
    const worktreeConfig = join(project, '.git/config.worktree'); // missing
    plan.keep = ['.git/hooks', '.git/config', '.git/commondir', '.git/config.worktree'].map((name) => join(project, name));
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { sandboxAcpSpawn } = await import('./sandbox-acp-spawn');
    const scope = createScope();
    const result = await sandboxAcpSpawn(launch(), plan, scope, load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { denyWrite: string[] } };
    // The seeded commondir is bound read-only as itself; the missing .git file is masked (not an empty folder git would read).
    expect(filesystem.denyWrite).toContain(commondir);
    expect(filesystem.denyWrite).toContain(worktreeConfig);
    expect(filesystem.denyWrite).not.toContain(join(worktreeConfig, '-'));
    // Nothing is taken back while the session runs: another sandbox on the same project binds the same host file, so
    // the seeded '.' stays (harmless to git) until the next Gugu start sweeps it, when nothing is bound to it.
    result.release?.();
    await scope.dispose();
    expect(await readFile(commondir, 'utf8')).toBe('.');
  });

  it.runIf(process.platform === 'linux')('gives a sub-folder project with no repo of its own an empty-folder .git, not an empty file', async () => {
    const plan = await sandboxPlan();
    const project = join(root, 'project');
    const gitDir = join(project, '.git'); // the project sits inside a bigger repo and has no .git of its own
    plan.keep = [gitDir];
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { sandboxAcpSpawn } = await import('./sandbox-acp-spawn');
    await sandboxAcpSpawn(launch(), plan, createScope(), load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { denyWrite: string[] } };
    // The whole .git is kept as a folder (srt makes the parent a dir for a path below it): outside git walks up to the
    // repo above instead of failing on an empty-file gitlink, while the read-only folder lets the agent write nothing in it.
    expect(filesystem.denyWrite).toContain(join(gitDir, '-'));
    expect(filesystem.denyWrite).not.toContain(gitDir);
  });

  it('git inside knows the person\'s name, and nothing of the folders that stand for missing files', async () => {
    const plan = await sandboxPlan();
    const project = join(root, 'project');
    const git = (...args: string[]) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: join(plan.handed, 'gitconfig') } });
    await mkdir(join(project, '.claude'), { recursive: true });
    await mkdir(join(project, '.idea'));
    await writeFile(join(project, '.claude/CLAUDE.md'), '');
    execFileSync('git', ['-C', project, 'init', '-q']);
    execFileSync('git', ['-C', project, 'config', 'user.name', 'Zoë "Z" O\\Neil']);
    plan.keep = ['.git/hooks', '.mcp.json', '.claude', '.idea'].map((name) => join(project, name));
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { sandboxAcpSpawn } = await import('./sandbox-acp-spawn');
    await sandboxAcpSpawn(launch(), plan, createScope(), load);
    execFileSync('git', ['-C', project, 'config', '--unset', 'user.name']);
    expect(git('config', 'user.name').trim()).toBe('Zoë "Z" O\\Neil');
    // A folder with something in it is the person's own; `.idea` is empty, so another session's.
    await mkdir(join(project, '.mcp.json'));
    expect(git('status', '--short', '--untracked-files=all').trim()).toBe('?? .claude/CLAUDE.md');
    expect(git('clean', '-nd').trim()).toBe('Would remove .claude/');
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { denyWrite: string[] } };
    expect(filesystem.denyWrite).toEqual([plan.keep[0], process.platform === 'linux' ? join(project, '.mcp.json/-') : plan.keep[1], plan.keep[2], plan.keep[3]]);
  });

  it('an engine Gugu installed can be read behind its launcher: that version, not the ones beside it', async () => {
    vi.resetModules(); // srt is started once per process: a new one for this case
    const { sandboxAcpSpawn } = await import('./sandbox-acp-spawn');
    const { srt, load } = fakeSrt();
    const installs = join(root, 'agents/mise/data/installs');
    const engine = join(installs, 'http-gugu-claude/2.1.0/bin/claude');
    const launcher = join(root, 'agents/mise-bin/claude');
    await mkdir(join(engine, '..'), { recursive: true });
    await mkdir(join(launcher, '..'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(engine, 'binary');
    await writeFile(launcher, `#!/bin/sh\n# gugu-release: 2.1.0\n{ true > '${installs}/http-gugu-claude/2.1.0/.gugu-sessions/'"$$"; } 2>/dev/null\nexec '${engine}' "$@"\n`);
    await sandboxAcpSpawn({ ...launch(), args: [], executable: launcher }, await sandboxPlan(), createScope(), load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toContain(join(installs, 'http-gugu-claude/2.1.0'));
    for (const tooWide of [root, join(root, 'agents'), installs, join(installs, 'http-gugu-claude')]) expect(filesystem.allowRead).not.toContain(tooWide);
  });

  it.runIf(process.platform === 'linux')('says which program it cannot find when that lies behind a linked folder', async () => {
    vi.resetModules();
    const { sandboxAcpSpawn } = await import('./sandbox-acp-spawn');
    const { load } = fakeSrt();
    await mkdir(join(root, 'v2/bin'), { recursive: true });
    await writeFile(join(root, 'v2/bin/claude'), 'binary');
    await symlink(join(root, 'v2'), join(root, 'current'));
    await expect(sandboxAcpSpawn({ ...launch(), executable: join(root, 'current/bin/claude') }, await sandboxPlan(), createScope(), load))
      .rejects.toThrow(/找不到引擎要用的程序 .*current\/bin\/claude/);
  });
});
