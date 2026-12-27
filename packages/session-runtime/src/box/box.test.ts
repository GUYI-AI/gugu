import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import { boxed, type SrtLoader } from './box';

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
    hide: [join(root, 'shared')],
    loopback: ['127.0.0.1:34201'],
    tmp,
    handed,
    roots: join(handed, 'roots.pem'),
    tmpEnv: ['CLAUDE_CODE_TMPDIR'],
    failed: { missing: 'MISSING {missing}', ubuntu: 'NOT ALLOWED {command}', denied: 'NOT ALLOWED', linkedFolder: 'LINKED {file}' },
  };
}

// Its command still runs, and holds a profile as srt's does: on macOS boxed() refuses one without.
function fakeSrt(errors: string[] = [], wrapped = ['/usr/bin/env', `PROFILE='(version 1)'`]) {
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

describe('boxed', () => {
  it('with the sandbox off returns the very launch it was given and never loads srt', async () => {
    const spawn = launch();
    const before = structuredClone(spawn);
    const { load } = fakeSrt();
    const result = await boxed(spawn, undefined, createScope(), load);
    expect(result).toBe(spawn);
    expect(result).toEqual(before);
    expect(load).not.toHaveBeenCalled();
  });

  // Before the next case: srt is started once per process, and a failed start is not kept.
  it('fails the launch when the computer lacks what the sandbox needs', async () => {
    const { srt, load } = fakeSrt(['bubblewrap (bwrap) not installed']);
    await expect(boxed(launch(), await sandboxPlan(), createScope(), load)).rejects.toThrow(/^MISSING .*bubblewrap/);
    expect(srt.wrapWithSandboxArgv).not.toHaveBeenCalled();
  });

  it('says the computer cannot run a sandbox when a first try fails, as in a container', async () => {
    const { load } = fakeSrt([], ['/bin/sh', '-c', 'echo "cannot mount proc" >&2; exit 1']);
    await expect(boxed(launch(), await sandboxPlan(), createScope(), load)).rejects.toThrow(/^NOT ALLOWED/);
  });

  it('gives srt the plan as it is, and cleans up with the session', async () => {
    const { srt, load } = fakeSrt();
    const scope = createScope();
    const plan = await sandboxPlan();
    await mkdir(join(root, 'project/.git/hooks'), { recursive: true });
    await mkdir(join(root, 'shared'));
    const spawn = { ...launch(), release: vi.fn() };
    const result = await boxed(spawn, plan, scope, load);

    expect(result.command).toBe('/usr/bin/env');
    expect(result.cwd).toBe(spawn.cwd);
    expect(result.env).toBe(spawn.env);
    // What a system leaves open is closed in the command that is launched.
    expect(result.args.join(' ').includes('(deny process-info*)')).toBe(process.platform === 'darwin');
    expect(result.args.at(-1)).toBe(`exec env 'HOME=${root}/config' 'TMPDIR=${plan.tmp}' 'CLAUDE_CODE_TMPDIR=${plan.tmp}' 'NO_PROXY=' 'no_proxy=' 'NODE_USE_ENV_PROXY=1' 'ELECTRON_GET_USE_PROXY=1' 'GIT_CONFIG_GLOBAL=${plan.tmp}/gitconfig' `
      + (process.platform === 'darwin' ? `'SSL_CERT_FILE=${plan.roots}' ` : '')
      + `'${process.execPath}' '${root}/bridge.js' 'it'\\''s'`);

    const [commandId, lists] = srt.registerCommandNetworkLists.mock.calls[0]!;
    expect(lists).toEqual({ allowedDomains: ['127.0.0.1:34201'] });
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as {
      filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
    };
    expect(filesystem.allowWrite).toEqual(plan.write);
    expect(filesystem.denyWrite).toEqual([join(root, 'project/.git/hooks')]);
    expect(filesystem.denyRead).toEqual(expect.arrayContaining([tmpdir(), join(root, 'shared')]));
    // Everything at the top of the disk but the system's own folders, whatever it is called there.
    const top = (await readdir('/')).map((name) => `/${name}`);
    expect(top.filter((path) => !filesystem.denyRead.includes(path) && !/^\/(\.|s?bin$|lib|usr$|etc$|opt$|nix$|snap$|dev$|proc$|sys$|System$|Library$|Applications$|private$|cores$)/.test(path)
      && !(process.platform === 'darwin' && ['/var', '/run'].includes(path)))).toEqual([]);
    for (const needed of ['/usr', '/etc']) expect(filesystem.denyRead).not.toContain(needed);
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([...plan.write, ...plan.read, join(root, 'http.sock')]));

    result.release?.();
    expect(spawn.release).toHaveBeenCalledOnce();
    expect(srt.cleanupAfterCommand).toHaveBeenCalledTimes(2); // the trial at start, and this launch
    await scope.dispose();
    expect(srt.unregisterCommandNetworkLists).toHaveBeenCalledWith(commandId);
    await expect(stat(plan.tmp)).rejects.toThrow('ENOENT');
    await expect(stat(plan.handed)).rejects.toThrow('ENOENT');
  });

  it('a root certificate file the launch names stays the one inside', async () => {
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { boxed } = await import('./box');
    await boxed({ ...launch(), env: { ...launch().env, SSL_CERT_FILE: '/their/own.pem' } }, await sandboxPlan(), createScope(), load);
    expect(srt.wrapWithSandboxArgv.mock.calls.at(-1)![0]).not.toContain('SSL_CERT_FILE');
  });

  it('git inside knows the person\'s name, and has settings of its own to write', async () => {
    const plan = await sandboxPlan();
    const project = join(root, 'project');
    execFileSync('git', ['init', '-q', project]);
    execFileSync('git', ['-C', project, 'config', 'user.name', 'Zoë "Z" O\\Neil']);
    vi.resetModules();
    const { boxed } = await import('./box');
    await boxed(launch(), plan, createScope(), fakeSrt().load);
    execFileSync('git', ['-C', project, 'config', '--unset', 'user.name']);
    expect(execFileSync('git', ['-C', project, 'config', 'user.name'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: join(plan.tmp, 'gitconfig') } }).trim()).toBe('Zoë "Z" O\\Neil');
    // `git config --global` replaces the file, so its folder is one the session writes.
    expect(plan.write).toContain(plan.tmp);
  });

  it('the tools of a project can be read where nvm keeps them, and nothing else there', async () => {
    const version = join(root, 'nvm/versions/node/v24'), npm = join(version, 'lib/node_modules/npm/bin/npm-cli.js');
    await mkdir(join(version, 'bin'), { recursive: true });
    await mkdir(join(npm, '..'), { recursive: true });
    await writeFile(join(version, 'bin/node'), '');
    await writeFile(npm, '');
    await symlink(npm, join(version, 'bin/npm'));
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { boxed } = await import('./box');
    await boxed({ ...launch(), args: [], env: { PATH: `${join(version, 'bin')}:/usr/bin:relative:${join(root, 'missing')}` } }, await sandboxPlan(), createScope(), load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([join(version, 'bin'), join(version, 'lib/node_modules')]));
    for (const tooWide of [version, join(root, 'nvm'), join(root, 'missing'), root]) expect(filesystem.allowRead).not.toContain(tooWide);
  });

  it('makes a git of its own for a folder: every argument arrives as given, and the settings of other agents stay as they are', async () => {
    const project = join(root, 'project'), program = join(root, 'git');
    await mkdir(join(project, '.claude'), { recursive: true });
    await writeFile(program, '#!/bin/sh\npwd\nfor a; do echo "[$a]"; done\n', { mode: 0o755 });
    const { srt, load } = fakeSrt();
    vi.resetModules();
    const { boxedGit } = await import('./box');
    const launcher = await boxedGit(join(root, 'launcher'), program, { write: [project], read: [join(root, 'elsewhere/.git')], keep: [join(project, '.claude')] }, (await sandboxPlan()).failed, load);
    const given = ['log', '--format=%H a  b', "it's", '$HOME "x" \\', '', '文件 1.txt', '*'];
    expect(execFileSync(launcher, given, { cwd: project, encoding: 'utf8' })).toBe(`${project}\n${given.map((one) => `[${one}]\n`).join('')}`);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowWrite: string[]; allowRead: string[]; denyWrite: string[] } };
    expect(filesystem).toMatchObject({ allowWrite: [project], denyWrite: [join(project, '.claude')] });
    expect(filesystem.allowRead).toContain(join(root, 'elsewhere/.git'));
  });

  it('an engine Gugu installed can be read behind its launcher: that version, not the ones beside it', async () => {
    vi.resetModules(); // srt is started once per process: a new one for this case
    const { boxed } = await import('./box');
    const { srt, load } = fakeSrt();
    const installs = join(root, 'agents/mise/data/installs');
    const engine = join(installs, 'http-gugu-claude/2.1.0/bin/claude');
    const launcher = join(root, 'agents/mise-bin/claude');
    await mkdir(join(engine, '..'), { recursive: true });
    await mkdir(join(launcher, '..'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(engine, 'binary');
    await writeFile(launcher, `#!/bin/sh\n# gugu-release: 2.1.0\n{ true > '${installs}/http-gugu-claude/2.1.0/.gugu-sessions/'"$$"; } 2>/dev/null\nexec '${engine}' "$@"\n`);
    await boxed({ ...launch(), args: [], executable: launcher }, await sandboxPlan(), createScope(), load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toContain(join(installs, 'http-gugu-claude/2.1.0'));
    for (const tooWide of [root, join(root, 'agents'), installs, join(installs, 'http-gugu-claude')]) expect(filesystem.allowRead).not.toContain(tooWide);
  });

  it.runIf(process.platform === 'linux')('says which program it cannot find when that lies behind a linked folder', async () => {
    vi.resetModules();
    const { boxed } = await import('./box');
    const { load } = fakeSrt();
    await mkdir(join(root, 'v2/bin'), { recursive: true });
    await writeFile(join(root, 'v2/bin/claude'), 'binary');
    await symlink(join(root, 'v2'), join(root, 'current'));
    await expect(boxed({ ...launch(), executable: join(root, 'current/bin/claude') }, await sandboxPlan(), createScope(), load))
      .rejects.toThrow(/^LINKED .*current\/bin\/claude$/);
  });
});
