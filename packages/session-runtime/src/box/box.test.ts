import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScope } from '@gugu/session-wire/util';
import type { AgentSandboxPlan } from '@gugu/session-core/agents/agent-run-context';
import type { AgentHostAcpSpawn } from '@gugu/session-core/agents/plugins';
import { boxed, type SrtLoader } from './box';
import { boxedSpawn } from './host';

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
    failed: { missing: 'MISSING {missing}', ubuntu: 'NOT ALLOWED {command}', denied: 'NOT ALLOWED' },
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
    // What the plan hides and no more: the rest of the computer is read as the person reads it.
    expect(filesystem.denyRead).toEqual([join(root, 'shared')]);
    expect(filesystem.allowRead).toEqual(expect.arrayContaining([...plan.write, ...plan.read]));

    await scope.dispose();
    expect(srt.reset).toHaveBeenCalledOnce();
    expect(srt.unregisterCommandNetworkLists).toHaveBeenCalledWith(commandId);
    await expect(stat(plan.tmp)).rejects.toThrow('ENOENT');
    await expect(stat(plan.handed)).rejects.toThrow('ENOENT');
  });

  it('asks once for connections to a host that wait together, and again for a later one', async () => {
    const { srt, load } = fakeSrt();
    const answers: ((allow: boolean) => void)[] = [];
    const ask = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)));
    await boxed(launch(), await sandboxPlan(), createScope(), ask, load);
    const reach = (srt.initialize.mock.calls as unknown as [unknown, (at: { host: string }) => Promise<unknown>][])[0]![1];
    const together = Promise.all([reach({ host: 'registry.npmjs.org' }), reach({ host: 'registry.npmjs.org' })]);
    expect(ask).toHaveBeenCalledTimes(1);
    answers[0]!(true);
    expect(await together).toEqual([true, true]);
    const later = reach({ host: 'registry.npmjs.org' });
    expect(ask).toHaveBeenCalledTimes(2);
    answers[1]!(false);
    expect(await later).toMatchObject({ allow: false });
  });

  it('git inside reads the person\'s settings, and writes its own', async () => {
    const plan = await sandboxPlan();
    const home = join(root, 'home'), settings = join(home, '.gitconfig');
    await mkdir(home);
    await writeFile(settings, '[user]\nname = Zoë\n');
    vi.stubEnv('HOME', home);
    await boxed(launch(), plan, createScope(), refuse, fakeSrt().load);
    vi.unstubAllEnvs();
    const env = { ...process.env, HOME: join(root, 'config'), GIT_CONFIG_GLOBAL: join(plan.tmp, 'gitconfig') };
    expect(execFileSync('git', ['config', 'user.name'], { cwd: root, encoding: 'utf8', env }).trim()).toBe('Zoë');
    execFileSync('git', ['config', '--global', 'user.name', 'agent'], { cwd: root, env });
    expect(await readFile(settings, 'utf8')).toBe('[user]\nname = Zoë\n');
    // `git config --global` replaces the file, so its folder is one the session writes.
    expect(plan.write).toContain(plan.tmp);
  });

  it('an engine Gugu installed can be read behind its launcher: that version, not the ones beside it', async () => {
    const { srt, load } = fakeSrt();
    const installs = join(root, 'agents/mise/data/installs');
    const plan = { ...await sandboxPlan(), hide: [join(root, 'agents'), join(root, 'auth.json')] };
    const engine = join(installs, 'http-gugu-claude/2.1.0/bin/claude');
    const launcher = join(root, 'agents/mise-bin/claude');
    await mkdir(join(engine, '..'), { recursive: true });
    await mkdir(join(launcher, '..'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{}');
    await writeFile(engine, 'binary');
    await writeFile(launcher, `#!/bin/sh\n# gugu-release: 2.1.0\n{ true > '${installs}/http-gugu-claude/2.1.0/.gugu-sessions/'"$$"; } 2>/dev/null\nexec '${engine}' "$@"\n`);
    await boxed({ ...launch(), args: [], executable: launcher }, plan, createScope(), refuse, load);
    const { filesystem } = (srt.wrapWithSandboxArgv.mock.calls.at(-1) as unknown[])[2] as { filesystem: { allowRead: string[] } };
    expect(filesystem.allowRead).toContain(join(installs, 'http-gugu-claude/2.1.0'));
    // Never a folder with hidden ones inside, which would open them.
    for (const tooWide of [root, join(root, 'agents')]) expect(filesystem.allowRead).not.toContain(tooWide);
    for (const others of [installs, join(installs, 'http-gugu-claude')]) expect(filesystem.allowRead).not.toContain(others);
  });
});
