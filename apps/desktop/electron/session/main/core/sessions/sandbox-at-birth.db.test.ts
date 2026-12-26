import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../shared/host-localization';
import { events } from '@main/lib/events';
import { scriptsHeldChannel } from '@shared/core/sessions/provisionEvents';
import { setSessionNamer } from './session-name';

setSessionHostCopy(hostCatalog('zh-CN').sessionHost);
// Whether a session runs in the sandbox is decided when it is created and kept in its row, on every way to make one.
const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  /** The harness's switch in Agents settings, per harness. */
  on: new Set<string>(),
  /** Harnesses tried in the sandbox. */
  tried: new Set<string>(),
  provision: vi.fn(async () => ({ guguAgentUserId: 'agent-1', chatId: '', admission: Promise.resolve() })),
}));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('no test database'); return mocks.db; } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@main/core/agent-hooks/agent-hook-service', () => ({ agentHookService: { emitAgentEvent: vi.fn() } }));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { birth: vi.fn(async () => undefined) } }));
vi.mock('@main/core/mcp-library/service', () => ({ mcpLibraryService: { list: async () => [] } }));
vi.mock('@main/core/acp/emdash-mcp-injector', () => ({ getEmdashIdentityProvisioner: () => mocks.provision }));
vi.mock('@main/core/agents/agent-run-context', () => ({ resolveLocalAgentRunContext: async () => ({ cli: { kind: 'resolved', path: '/fixture' } }) }));
vi.mock('@main/core/sessions/impl/harness-availability', () => ({ checkLocalHarnessAvailable: async () => null }));
vi.mock('@main/core/projects/project-manager', () => ({ projectManager: { getProject: () => ({}) } }));
vi.mock('@main/core/projects/operations/project-folders', () => ({ resolveProjectFolder: async () => ({ kind: 'root' }) }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: async () => ({ path: '/repo' }), resolveSession: () => ({ sessions: {} }) }));
vi.mock('./session-events', () => ({ sessionEvents: { _emit: vi.fn() } }));
vi.mock('./session-life', () => ({ sessionLife: () => ({ startAndAwait: async () => {} }) }));
vi.mock('./spawn-session', () => ({ mountSpawnedSession: async () => ({ workspaceId: 'workspace-1', path: '/repo' }) }));
vi.mock('@main/core/agents/fork-legs', () => ({ forkRuntimes: () => ['pty', 'acp'] }));
vi.mock('@main/core/agents/plugin-registry', () => ({ getPlugin: (id: string) => ({
  metadata: { name: id }, capabilities: { sessionBundle: { configRoot: { carryExclusions: [{ path: 'projects', upgradeHistory: true }, { path: 'logs' }] }, sandbox: mocks.tried.has(id) ? { bring: ['skills', 'AGENTS.md'] } : undefined } },
}) }));
vi.mock('@main/core/dependencies/installed-offered-agents', () => ({ installedOfferedAgents: () => ['claude', 'codex'] }));
vi.mock('@main/core/agents/agent-spawn-env', () => ({ readProviderSettings: async (id: string) => ({ sandbox: mocks.on.has(id) || undefined }) }));

const { createSessionStartingNow } = await import('./operations/createSession');
const { attachAgentToSession } = await import('./attach-agent-to-session');

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  mocks.on.clear();
  mocks.tried = new Set(['claude', 'codex']);
  mocks.provision.mockClear();
  vi.spyOn(process, 'getuid').mockReturnValue(1000);
  setSessionNamer({ defaultName: async (provider, taken) => `${provider} ${taken.length + 1}`, renameBound: async () => { throw new Error('no identities in this test'); } });
  fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
    INSERT INTO workspaces (id, type, kind, location, path) VALUES ('workspace-1', 'local', 'worktree', 'local', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, config) VALUES
      ('boxed', 'project-1', 'claude', 'acp', '{"version":"1","type":"acp","sandbox":true}'),
      ('open', 'project-1', 'claude', 'acp', '{"version":"1","type":"acp"}');
  `);
});
afterEach(() => {
  fixture.close();
  vi.restoreAllMocks();
  mocks.db = undefined;
  setSessionNamer(null);
});

type Ask = { provider?: string; type?: 'acp' | 'pty'; sandbox?: boolean; by?: string; under?: string };
const create = ({ provider = 'claude', type = 'acp', sandbox, by, under }: Ask) => createSessionStartingNow({
  projectId: 'project-1',
  sessionConfig: { version: '1', name: 'Task', initialSession: { id: 'made', provider: provider as never, title: 'Task', type,
    origin: { kind: 'create', firstUtterance: 'go' }, ...(sandbox === undefined ? {} : { sandbox }) } },
  workspaceConfig: { version: '2', workspace: { kind: 'repository-instance', workspaceId: 'workspace-1' } },
}, by || under ? { relations: { spawnedBySessionId: by ?? null, parentSessionId: under ?? null } as never } : undefined);
const marked = async (id = 'made') => (await fixture.db.select().from(sessions).where(eq(sessions.id, id)))[0]?.config?.sandbox;

describe('a new session', () => {
  it('runs as its harness\'s switch says, and keeps that when the switch changes', async () => {
    mocks.on.add('claude');
    expect(await create({})).toMatchObject({ success: true });
    expect(await marked()).toBe(true);
    const { sessionSandboxed } = await import('../acp/sandbox-plan');
    mocks.on.clear();
    expect(await sessionSandboxed('made')).toBe(true);
    // One created before the field existed, or with the switch off, stays out when it is turned on.
    mocks.on.add('claude');
    expect(await sessionSandboxed('open')).toBe(false);
  });

  it.each([[false, true, undefined], [true, false, true]] as const)('asked %s over a switch at %s', async (sandbox, on, kept) => {
    if (on) mocks.on.add('claude');
    expect(await create({ sandbox })).toMatchObject({ success: true });
    expect(await marked()).toBe(kept);
  });

  it.each([
    ['started by a sandboxed one', { by: 'boxed' }],
    ['of another harness, started by a sandboxed one', { by: 'boxed', provider: 'codex' }],
    ['placed under a sandboxed one', { by: 'open', under: 'boxed' }],
    ['started by a sandboxed one, placed elsewhere', { by: 'boxed', under: 'open' }],
  ])('%s is sandboxed', async (_what, ask) => {
    expect(await create(ask)).toMatchObject({ success: true });
    expect(await marked()).toBe(true);
  });

  it.each([
    ['asks to leave its parent\'s sandbox', { by: 'boxed', sandbox: false }, '它开的会话也必须开'],
    ['would be a terminal under a sandboxed one', { by: 'boxed', type: 'pty' as const }, '终端还不支持沙盒'],
    ['is of a harness never tried in the sandbox', { by: 'boxed', provider: 'gemini' }, 'gemini 还没在沙盒里测过'],
  ])('that %s is refused with the reason, before an agent or a row exists', async (_what, ask, why) => {
    expect(await create(ask)).toEqual({ success: false, error: { type: 'provision-failed', message: expect.stringContaining(why) } });
    expect(mocks.provision).not.toHaveBeenCalled();
    expect(await fixture.db.select().from(sessions)).toHaveLength(2);
  });

  it('that should be sandboxed is refused where Gugu runs as root', async () => {
    vi.spyOn(process, 'getuid').mockReturnValue(0);
    expect(await create({ sandbox: true })).toMatchObject({ success: false, error: { message: expect.stringContaining('以 root 身份运行') } });
    expect(await create({})).toMatchObject({ success: true });
  });

  it('a terminal with the switch on is refused, and says where the switch is', async () => {
    mocks.on.add('claude');
    expect(await create({ type: 'pty' })).toMatchObject({ success: false, error: { message: expect.stringContaining('市场 → 智能体 → 高级') } });
  });
});

const attach = (origin: object, more: object = {}) => attachAgentToSession({
  id: 'made', projectId: 'project-1', workspaceId: 'workspace-1', provider: 'claude', runtime: 'acp', origin, ...more } as never);

it.each([['boxed', false, true], ['open', true, undefined]] as const)('a fork of %s runs as its source, whatever the switch (%s) says', async (source, on, kept) => {
  if (on) mocks.on.add('claude');
  await attach({ kind: 'fork', forkedFrom: { sessionId: source } }, { forkFromProviderSessionId: 'native' });
  expect(await marked()).toBe(kept);
});

it('an imported session is not in the sandbox, whatever the switch says: its records are where a sandbox does not read', async () => {
  mocks.on.add('claude');
  expect(await createSessionStartingNow({
    projectId: 'project-1', workspaceConfig: { version: '2', workspace: { kind: 'repository-instance', workspaceId: 'workspace-1' } },
    sessionConfig: { version: '1', name: 'Old', initialSession: { id: 'made', provider: 'claude', title: 'Old', type: 'acp',
      origin: { kind: 'import', providerSessionId: 'old-native', recordPath: '/home/p/.claude/projects/x/old-native.jsonl' } } },
  } as never)).toMatchObject({ success: true });
  expect(await marked()).toBeUndefined();
});

it('an agent created with its own identity (agent.create) follows the switch', async () => {
  mocks.on.add('claude');
  await attach({ kind: 'resident' });
  expect(await marked()).toBe(true);
});

it('guards .git so a sandboxed agent cannot make Gugu read a config it wrote', async () => {
  const { planSandbox } = await import('../acp/sandbox-plan');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-git-')));
  vi.stubEnv('GUGU_HOME', join(root, 'gugu'));
  const plan = async (cwd: string) => (await planSandbox({ providerId: 'claude', cwd, sessionId: 'boxed' }, { customModel: { endpoint: 'http://127.0.0.1:9' }, configRootEnv: { CLAUDE_CONFIG_DIR: join(root, 'config') } } as never, false)).sandbox!;
  try {
    const repo = join(root, 'repo'); await mkdir(repo); execFileSync('git', ['init', '-q', repo]);
    const { keep } = await plan(repo);
    // A real repo: the redirect files are kept read-only. Planning a start changes nothing in the project.
    for (const name of ['hooks', 'config', 'commondir', 'config.worktree', 'worktrees', 'modules', 'info'].map((name) => `.git/${name}`)) expect(keep).toContain(join(repo, name));
    expect(keep).not.toContain(join(repo, '.git'));
    expect(existsSync(join(repo, '.git', 'commondir'))).toBe(false);
    // A linked-worktree .git (a file) or no repo: the whole .git is kept.
    const wtfile = join(root, 'wt'); await mkdir(wtfile); await writeFile(join(wtfile, '.git'), 'gitdir: /elsewhere');
    expect((await plan(wtfile)).keep).toContain(join(wtfile, '.git'));
    expect((await lstat(join(wtfile, '.git'))).isFile()).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

describe('what a sandboxed start may write', () => {
  let root: string, shared: string, cwd: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-plan-')));
    vi.stubEnv('GUGU_HOME', join(root, 'gugu'));
    [shared, cwd] = [join(root, 'shared'), join(root, 'project')];
    for (const folder of [cwd, join(shared, 'skills/mine'), join(shared, 'projects')]) await mkdir(folder, { recursive: true });
  });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });
  const own = (id: string) => join(root, 'gugu/sandbox-homes', id, 'config');
  const start = async (input: object) => {
    const { planSandbox } = await import('../acp/sandbox-plan');
    const made = await planSandbox({ providerId: 'codex', cwd, sessionId: 'boxed', ...input }, { customModel: { endpoint: 'http://127.0.0.1:9' }, configRootEnv: { CODEX_HOME: shared } } as never, false);
    await Promise.all([made.sandbox!.tmp, made.sandbox!.handed].map((folder) => rm(folder, { recursive: true })));
    return { ...made, sandbox: made.sandbox! };
  };

  it('is the project, the session\'s own config folder and a temp folder: never the config folder other sessions use', async () => {
    const { sandbox, configRootEnv } = await start({});
    expect(sandbox.write).toEqual([cwd, own('boxed'), sandbox.tmp]);
    expect(configRootEnv).toEqual({ CODEX_HOME: own('boxed') });
    expect(sandbox.hide).toEqual([shared]);
    expect(sandbox.read.filter((path) => path.startsWith(shared))).toEqual([join(shared, 'skills')]);
    expect(await readdir(shared)).toEqual(['projects', 'skills']);
    // Codex may write nothing a Claude outside would obey either; and with no repo here, no `.git`.
    expect(sandbox.keep).toEqual(expect.arrayContaining(['.codex', '.agents', '.mcp.json', '.claude', '.git', '.gugu.json', '.emdash.json'].map((name) => join(cwd, name))));
  });

  it('says so when it is the first in its project, for the pages that are open there', async () => {
    const said = () => vi.mocked(events.emit).mock.calls.filter(([channel]) => channel === scriptsHeldChannel).length;
    const before = said();
    await start({});
    expect(said()).toBe(before + 1);
    await start({ sessionId: 'next' });
    expect(said()).toBe(before + 1);
  });

  it('is nothing any harness runs from in the project: one that is not on this computer needs no stand-in, but what is there is kept', async () => {
    await mkdir(join(cwd, '.gemini'));
    const { sandbox: { keep } } = await start({});
    expect(keep).toContain(join(cwd, '.gemini'));
    expect(keep).not.toContain(join(cwd, '.qwen'));
  });

  it('is nothing of the kind in a folder inside it that is open in Gugu too', async () => {
    const inside = join(cwd, 'packages/web');
    await mkdir(join(root, 'elsewhere'));
    await mkdir(inside, { recursive: true });
    fixture.sqlite.prepare('INSERT INTO projects (id, name, path) VALUES (?, ?, ?), (?, ?, ?)').run('inside', 'Web', inside, 'other', 'Other', join(root, 'elsewhere'));
    const { sandbox: { keep } } = await start({});
    expect(keep).toEqual(expect.arrayContaining(['.claude', '.gugu.json', '.git'].map((name) => join(inside, name))));
    expect(keep.filter((path) => path.startsWith(join(root, 'elsewhere')))).toEqual([]);
  });

  it('reads of what Gugu laid out for sessions only what this start names', async () => {
    const packages = join(root, 'gugu/capability-packages');
    const { sandbox } = await start({ sessionMeta: { options: { plugins: [{ path: join(packages, 'claude/gugu/1-a') }] } }, env: { ROOTS: JSON.stringify([join(packages, 'codex/skills/b')]) } });
    expect(sandbox.read.filter((path) => path.startsWith(packages)).sort()).toEqual([join(packages, 'claude/gugu/1-a'), join(packages, 'codex/skills/b')]);
  });

  it('is the same folder at every start; a fork gets its own with the source\'s records, a side chat uses its source\'s', async () => {
    await start({});
    await mkdir(join(own('boxed'), 'projects'));
    await writeFile(join(own('boxed'), 'projects/a.jsonl'), 'said');
    expect((await start({ providerSessionId: 'native' })).sandbox.write[1]).toBe(own('boxed'));
    expect((await start({ sessionId: 'side', sourceSessionId: 'boxed', forkFromProviderSessionId: 'native' })).sandbox.write[1]).toBe(own('boxed'));
    fixture.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config) VALUES ('fork', 'project-1', 'codex', 'acp', '{"version":"1","type":"acp","sandbox":true,"forkedFrom":{"sessionId":"boxed"}}')`);
    expect((await start({ sessionId: 'fork', forkFromProviderSessionId: 'native' })).sandbox.write[1]).toBe(own('fork'));
    expect(await readFile(join(own('fork'), 'projects/a.jsonl'), 'utf8')).toBe('said');
    // Once it has its own agent session, its records are its own.
    await writeFile(join(own('fork'), 'projects/a.jsonl'), 'said more');
    await start({ sessionId: 'fork', providerSessionId: 'its-own', forkFromProviderSessionId: 'native' });
    expect(await readFile(join(own('fork'), 'projects/a.jsonl'), 'utf8')).toBe('said more');
  });

  it('leaves out the project files that the project\'s git settings run', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args]);
    git('init', '-q');
    git('config', 'filter.notes.clean', 'sh tools/clean.sh %f');
    git('config', 'filter.notes.smudge', 'smudge.sh');
    git('config', 'core.fsmonitor', '/elsewhere/monitor');
    git('config', 'alias.x', '!tools/alias.sh');
    await writeFile(join(cwd, 'real.sh'), '');
    await symlink('real.sh', join(cwd, 'smudge.sh'));
    const { sandbox } = await start({});
    const named = sandbox.keep.filter((path) => /(sh|monitor)$/.test(path));
    expect(named.sort()).toEqual([join(cwd, 'real.sh'), join(cwd, 'smudge.sh'), join(cwd, 'tools/clean.sh')]);
  });

  it('leaves out the settings files that git\'s settings include, met condition or not, and what those name', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
    const kept = async () => (await start({})).sandbox.keep;
    git('init', '-q');
    git('config', 'include.path', '../.gitconfig');
    git('config', 'includeIf.onbranch:later.path', '../later.conf');
    await writeFile(join(cwd, '.gitconfig'), '[include]\n\tpath = tools/more.conf\n');
    await writeFile(join(cwd, 'later.conf'), '[core]\n\tfsmonitor = tools/later.sh\n');
    expect(await kept()).toEqual(expect.arrayContaining(['.gitconfig', 'tools/more.conf', 'later.conf', 'tools/later.sh'].map((name) => join(cwd, name))));
    // Those of a submodule, and of a bigger repository around the project.
    await mkdir(join(cwd, '.git/modules/lib'), { recursive: true });
    await writeFile(join(cwd, '.git/modules/lib/HEAD'), 'ref: refs/heads/main');
    await writeFile(join(cwd, '.git/modules/lib/config'), '[core]\n\tworktree = ../../../lib\n\tfsmonitor = ./watch.sh\n[include]\n\tpath = ../../../lib/own.conf\n');
    expect(await kept()).toEqual(expect.arrayContaining(['lib/watch.sh', 'lib/own.conf'].map((name) => join(cwd, name))));
    await rm(join(cwd, '.git'), { recursive: true });
    execFileSync('git', ['init', '-q', root]);
    execFileSync('git', ['-C', root, 'config', 'include.path', '../project/up.conf']);
    execFileSync('git', ['-C', root, 'config', 'filter.z.clean', 'project/tools/z.sh']);
    expect(await kept()).toEqual(expect.arrayContaining([join(cwd, 'up.conf'), join(cwd, 'tools/z.sh')]));
  });
});

it('a sandboxed session is refused the agent session of another one', async () => {
  const { requireOwnAgentSession } = await import('../acp/sandbox-plan');
  fixture.sqlite.exec("UPDATE sessions SET provider_session_id = id || '-native'");
  await requireOwnAgentSession('boxed', 'boxed-native');
  await requireOwnAgentSession('open', 'boxed-native');
  await expect(requireOwnAgentSession('boxed', 'open-native')).rejects.toThrow('the agent session of another one');
});
