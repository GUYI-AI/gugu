import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { setSessionNamer } from './session-name';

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
  metadata: { name: id }, capabilities: { sessionBundle: { sandbox: mocks.tried.has(id) ? { keep: { project: [], configRoot: ['config.toml', 'rules'] }, mustExist: ['config.toml', 'rules/', 'settings.json'] } : undefined } },
}) }));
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
    expect(await create({ sandbox: true })).toMatchObject({ success: false, error: { message: expect.stringContaining('用 root 运行') } });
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

it('an agent created with its own identity (agent.create) follows the switch', async () => {
  mocks.on.add('claude');
  await attach({ kind: 'resident' });
  expect(await marked()).toBe(true);
});

it('what a killed Gugu left in the place of a file goes at the next start, and nothing that is the person\'s', async () => {
  const { clearSandboxLeftovers } = await import('../acp/sandbox-plan');
  const root = await mkdtemp(join(tmpdir(), 'sandbox-left-'));
  const place = async (id: string, session: string, make: (file: string) => Promise<unknown>) => {
    const file = join(root, id, '.mcp.json');
    await mkdir(join(root, id, '.x'), { recursive: true });
    await make(file);
    fixture.sqlite.prepare("INSERT INTO workspaces (id, type, path) VALUES (?, 'local', ?)").run(id, join(root, id));
    fixture.sqlite.prepare("INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config) SELECT ?, project_id, ?, provider, runtime, config FROM sessions WHERE id = ?").run(`s-${id}`, id, session);
    return async () => (await readdir(join(root, id))).sort();
  };
  try {
    // 'left' also has an empty-folder .git (a killed sandbox's sub-folder-project placeholder): it goes too.
    const left = await place('left', 'boxed', async (file) => { await mkdir(file); await mkdir(join(root, 'left', '.git')); });
    const filled = await place('filled', 'boxed', async (file) => { await mkdir(file); await writeFile(join(file, 'a'), ''); });
    // 'real' has a .git with content (a real repo): rmdir cannot take it, so it stays; its seeded commondir of just '.'
    // is the one thing swept now (nothing is bound to it at startup), leaving the rest of .git alone.
    const real = await place('real', 'boxed', async (file) => { await writeFile(file, ''); await mkdir(join(root, 'real', '.git')); await writeFile(join(root, 'real', '.git', 'HEAD'), ''); await writeFile(join(root, 'real', '.git', 'commondir'), '.'); });
    const never = await place('never', 'open', (file) => mkdir(file));
    await clearSandboxLeftovers();
    expect(await left()).toEqual(['.x']);
    expect(await real()).toEqual(['.git', '.mcp.json', '.x']);
    expect(existsSync(join(root, 'real', '.git', 'commondir'))).toBe(false);
    expect(await readFile(join(root, 'real', '.git', 'HEAD'), 'utf8')).toBe('');
    for (const kept of [filled, never]) expect(await kept()).toEqual(['.mcp.json', '.x']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('guards .git so a sandboxed agent cannot make Gugu read a config it wrote', async () => {
  const { planSandbox } = await import('../acp/sandbox-plan');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-git-')));
  const config = join(root, 'config'); await mkdir(config);
  const plan = (cwd: string) => planSandbox({ providerId: 'claude', cwd }, { customModel: { endpoint: 'http://127.0.0.1:9' }, configRootEnv: { CLAUDE_CONFIG_DIR: config } } as never, false);
  try {
    const repo = join(root, 'repo'); await mkdir(repo); execFileSync('git', ['init', '-q', repo]);
    const { keep } = await plan(repo);
    // A real repo: the redirect files are kept read-only, and commondir is seeded with git's own default.
    for (const name of ['.git/hooks', '.git/config', '.git/commondir', '.git/config.worktree']) expect(keep).toContain(join(repo, name));
    expect(keep).not.toContain(join(repo, '.git'));
    expect(await readFile(join(repo, '.git', 'commondir'), 'utf8')).toBe('.');
    // An existing commondir is left untouched.
    await writeFile(join(repo, '.git', 'commondir'), '../somewhere');
    await plan(repo);
    expect(await readFile(join(repo, '.git', 'commondir'), 'utf8')).toBe('../somewhere');
    // A linked-worktree .git (a file) or no repo: the whole .git is kept.
    const wtfile = join(root, 'wt'); await mkdir(wtfile); await writeFile(join(wtfile, '.git'), 'gitdir: /elsewhere');
    expect((await plan(wtfile)).keep).toContain(join(wtfile, '.git'));
    expect((await lstat(join(wtfile, '.git'))).isFile()).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('a config a harness cannot start without is made when missing, and left alone when there', async () => {
  const { planSandbox } = await import('../acp/sandbox-plan');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sandbox-plan-')));
  const [cwd, config] = [join(root, 'project'), join(root, 'config')];
  await mkdir(cwd);
  await mkdir(config);
  const plan = () => planSandbox({ providerId: 'codex', cwd }, { customModel: { endpoint: 'http://127.0.0.1:9' }, configRootEnv: { CODEX_HOME: config } } as never, false);
  try {
    await plan();
    expect(await readdir(config)).toEqual(['config.toml', 'rules', 'settings.json']);
    expect(await readFile(join(config, 'settings.json'), 'utf8')).toBe('{}');
    await writeFile(join(config, 'config.toml'), 'model = "mine"');
    const { tmp, handed, keep } = await plan();
    // Codex may write nothing a Claude outside would obey either.
    expect(keep).toEqual(expect.arrayContaining(['.codex', '.mcp.json', '.claude'].map((name) => join(cwd, name))));
    // No repo here: the whole .git is kept, so the agent cannot forge one Gugu would read.
    expect(keep).toContain(join(cwd, '.git'));
    expect(await readFile(join(config, 'config.toml'), 'utf8')).toBe('model = "mine"');
    await Promise.all([tmp, handed].map((folder) => rm(folder, { recursive: true })));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
