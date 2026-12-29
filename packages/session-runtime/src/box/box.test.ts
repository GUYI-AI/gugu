import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import { boxed, type SrtLoader } from './box';
import { boxedSpawn } from './host';

const worker = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('@gugu/session-wire/worker', () => ({ spawnWorker: worker.spawn }));

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-spawn-test-')));
  await writeFile(join(root, 'bridge.js'), '');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const refuse = async () => false;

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
    denyWrite: [join(root, 'config/.kept')],
    hide: [join(root, 'shared')],
    loopback: ['127.0.0.1:34201'],
    tmp,
    handed,
    tmpEnv: ['CLAUDE_CODE_TMPDIR'],
    quiet: { env: ['QUIET=1'], args: ['-c', 'features.quiet=false'] },
    failed: { missing: 'MISSING {missing}', ubuntu: 'NOT ALLOWED {command}', denied: 'NOT ALLOWED', linkedFolder: 'LINKED {file}' },
  };
}

function fakeSrt(errors: string[] = [], wrapped = ['/usr/bin/env']) {
  const srt = {
    isSupportedPlatform: vi.fn(() => true),
    checkDependencies: vi.fn(() => ({ errors, warnings: [] })),
    initialize: vi.fn(async () => {}),
    registerCommandNetworkLists: vi.fn(),
    unregisterCommandNetworkLists: vi.fn(),
    getLinuxHttpSocketPath: vi.fn(() => join(root, 'http.sock')),
    getLinuxSocksSocketPath: vi.fn(() => undefined),
    cleanupAfterCommand: vi.fn(),
    reset: vi.fn(async () => {}),
    wrapWithSandboxArgv: vi.fn(async (command: string) => ({ argv: [...wrapped, '/bin/sh', '-c', command], env: {} })),
  };
  const load: SrtLoader = vi.fn(async () => srt as never);
  return { srt, load };
}

/** The callback srt calls for a host no list allows. */
const reachOf = (srt: ReturnType<typeof fakeSrt>['srt']) =>
  (srt.initialize.mock.calls as unknown as [unknown, (at: { host: string }) => Promise<unknown>][])[0]![1];

describe('boxed', () => {
  it('with the sandbox off returns the very launch it was given and starts no box', async () => {
    const spawn = launch();
    const before = structuredClone(spawn);
    const result = await boxedSpawn(spawn, undefined, createScope(), { entry: '/nowhere', ask: refuse, logger: console as never });
    expect(result).toBe(spawn);
    expect(result).toEqual(before);
  });

  it('fails the launch when the computer lacks what the sandbox needs', async () => {
    const { srt, load } = fakeSrt(['bubblewrap (bwrap) not installed']);
    await expect(boxed(launch(), await sandboxPlan(), createScope(), refuse, load)).rejects.toThrow(/^MISSING .*bubblewrap/);
    expect(srt.wrapWithSandboxArgv).not.toHaveBeenCalled();
  });

  it('says the computer cannot run a sandbox when a first try fails, as in a container', async () => {
    const { load } = fakeSrt([], ['/bin/sh', '-c', 'echo "cannot mount proc" >&2; exit 1']);
    await expect(boxed(launch(), await sandboxPlan(), createScope(), refuse, load)).rejects.toThrow(/^NOT ALLOWED/);
  });

  it('gives srt the plan as it is, and cleans up with the session', async () => {
    const { srt, load } = fakeSrt();
    const scope = createScope();
    const plan = await sandboxPlan();
    await mkdir(join(root, 'shared'));
    await mkdir(join(root, 'project'), { recursive: true });
    await mkdir(join(root, 'config/.kept'), { recursive: true });
    const spawn = launch();
    const result = await boxed(spawn, plan, scope, refuse, load);

    expect(result.command).toBe('/usr/bin/env');
    expect(result.cwd).toBe(spawn.cwd);
    expect(result.env).toBe(spawn.env);
    const noProxy = process.platform === 'linux' ? "'NO_PROXY=localhost,::1' 'no_proxy=localhost,::1' " : '';
    expect(result.args.at(-1)).toBe(`exec env 'HOME=${root}/config' 'TMPDIR=${plan.tmp}' 'CLAUDE_CODE_TMPDIR=${plan.tmp}' ${noProxy}'QUIET=1' 'NODE_USE_ENV_PROXY=1' 'ELECTRON_GET_USE_PROXY=1' 'GIT_CONFIG_GLOBAL=${plan.tmp}/gitconfig' `
      + `'${process.execPath}' '${root}/bridge.js' 'it'\\''s' '-c' 'features.quiet=false'`);

    const [commandId, lists] = srt.registerCommandNetworkLists.mock.calls[0]!;
    expect(lists).toEqual({ allowedDomains: ['127.0.0.1:34201'] });
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as {
      filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
    };
    expect(filesystem.allowWrite).toEqual(plan.write);
    expect(filesystem.denyWrite).toEqual(plan.denyWrite);
    expect(filesystem.denyRead).toEqual(expect.arrayContaining([tmpdir(), join(root, 'shared')]));
    // Everything at the top of the disk but the system's own folders, whatever it is called there.
    const top = (await readdir('/')).map((name) => `/${name}`);
    expect(top.filter((path) => !filesystem.denyRead.includes(path) && !/^\/(\.|s?bin$|lib|usr$|etc$|opt$|nix$|snap$|dev$|proc$|sys$|System$|Library$|Applications$|private$|cores$)/.test(path)
      && !(process.platform === 'darwin' && ['/var', '/run'].includes(path)))).toEqual([]);
    for (const needed of ['/usr', '/etc']) expect(filesystem.denyRead).not.toContain(needed);
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([...plan.write, ...plan.read, join(root, 'http.sock')]));

    await scope.dispose();
    expect(srt.reset).toHaveBeenCalledOnce();
    expect(srt.unregisterCommandNetworkLists).toHaveBeenCalledWith(commandId);
  });

  it('asks once for connections to a host that wait together, and again for a later one', async () => {
    const { srt, load } = fakeSrt();
    const answers: ((allow: boolean) => void)[] = [];
    const ask = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)));
    await boxed(launch(), await sandboxPlan(), createScope(), ask, load);
    const reach = reachOf(srt);
    const together = Promise.all([reach({ host: '93.184.215.14' }), reach({ host: '93.184.215.14' })]);
    await vi.waitFor(() => expect(ask).toHaveBeenCalled());
    answers[0]!(true);
    expect(await together).toEqual([true, true]);
    expect(ask).toHaveBeenCalledTimes(1);
    const later = reach({ host: '93.184.215.14' });
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    answers[1]!(false);
    expect(await later).toMatchObject({ allow: false });
  });

  it.each(['127.0.0.1', 'localhost', '[::1]', '169.254.169.254', '192.168.1.1', '10.1.2.3'])(
    'refuses %s without asking, though the answer would be yes, as at full access', async (host) => {
      const { srt, load } = fakeSrt();
      const ask = vi.fn(async () => true);
      await boxed(launch(), await sandboxPlan(), createScope(), ask, load);
      expect(await reachOf(srt)({ host })).toMatchObject({ allow: false });
      expect(ask).not.toHaveBeenCalled();
    });

  it('git inside knows the person\'s name, and has settings of its own to write', async () => {
    const plan = await sandboxPlan();
    const project = join(root, 'project');
    execFileSync('git', ['init', '-q', project]);
    execFileSync('git', ['-C', project, 'config', 'user.name', 'Zoë "Z" O\\Neil']);
    await boxed(launch(), plan, createScope(), refuse, fakeSrt().load);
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
    await boxed({ ...launch(), args: [], env: { PATH: `${join(version, 'bin')}:/usr/bin:relative:${join(root, 'missing')}` } }, await sandboxPlan(), createScope(), refuse, load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([join(version, 'bin'), join(version, 'lib/node_modules')]));
    for (const tooWide of [version, join(root, 'nvm'), join(root, 'missing'), root]) expect(filesystem.allowRead).not.toContain(tooWide);
  });

  it('an engine Gugu installed can be read behind its launcher: that version, not the ones beside it', async () => {
    const { srt, load } = fakeSrt();
    const installs = join(root, 'agents/mise/data/installs');
    const engine = join(installs, 'http-gugu-claude/2.1.0/bin/claude');
    const launcher = join(root, 'agents/mise-bin/claude');
    await mkdir(join(engine, '..'), { recursive: true });
    await mkdir(join(launcher, '..'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(engine, 'binary');
    await writeFile(launcher, `#!/bin/sh\n# gugu-release: 2.1.0\n{ true > '${installs}/http-gugu-claude/2.1.0/.gugu-sessions/'"$$"; } 2>/dev/null\nexec '${engine}' "$@"\n`);
    await boxed({ ...launch(), args: [], executable: launcher }, await sandboxPlan(), createScope(), refuse, load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toContain(join(installs, 'http-gugu-claude/2.1.0'));
    for (const tooWide of [root, join(root, 'agents'), installs, join(installs, 'http-gugu-claude')]) expect(filesystem.allowRead).not.toContain(tooWide);
  });

  it.runIf(process.platform === 'linux')('says which program it cannot find when that lies behind a linked folder', async () => {
    const { load } = fakeSrt();
    await mkdir(join(root, 'v2/bin'), { recursive: true });
    await writeFile(join(root, 'v2/bin/claude'), 'binary');
    await symlink(join(root, 'v2'), join(root, 'current'));
    await expect(boxed({ ...launch(), executable: join(root, 'current/bin/claude') }, await sandboxPlan(), createScope(), refuse, load))
      .rejects.toThrow(/^LINKED .*current\/bin\/claude$/);
  });
});

describe('boxedSpawn', () => {
  it('a box that ends by itself is said so and takes its questions back; its folders go with the session', async () => {
    let exit!: () => void;
    let asked!: (event: { id: string; host: string }) => void;
    const scope = createScope();
    const plan = await sandboxPlan();
    worker.spawn.mockResolvedValueOnce({
      scope: scope.child('box'),
      whenExited: new Promise<void>((resolve) => { exit = resolve; }),
      client: {
        asked: { subscribe: async (_: unknown, { onEvent }: { onEvent: typeof asked }) => { asked = onEvent; return () => {}; } },
        wrap: async () => ({ command: '/usr/bin/env', args: [] }),
        answer: async () => {},
      },
    });
    let signal!: AbortSignal;
    const { lost } = await boxedSpawn(launch(), plan, scope, { entry: '/box.js', logger: console as never,
      ask: (_, ends) => { signal = ends; return new Promise<boolean>(() => {}); } });
    asked({ id: '1', host: 'example.com' });
    expect(signal.aborted).toBe(false);
    exit();
    await lost;
    expect(signal.aborted).toBe(true);
    await scope.dispose();
    await expect(stat(plan.tmp)).rejects.toThrow('ENOENT');
    await expect(stat(plan.handed)).rejects.toThrow('ENOENT');
  });
});
