/**
 * #6264 升级上来的机器:重启前就有的会话,它的项目在新进程里还没被打开时,唤醒它(MCP 旧卡来敲门、云端投递)
 * 要当场把项目打开,❌ 报 `Project … not found`。
 *
 * 现场(2026-09-25 d22,server 0.2.157):两条会话建在旧版远端建会话用的 `task-home` 项目里(随机 id,
 * 目录 ~/.config/咕咕/task-home,不是固定 id 的隐藏任务工作区)。重启后它们在 tmux 里的 agent 6 秒内拿旧卡来敲门,
 * 那时启动时的 `openAllEmdashProjects` 还没打开这个项目 → 唤醒失败 → MCP 回 401 → 这条会话里的咕咕工具全部失效。
 */
import { mkdir, mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { canonicalPath, FilesRuntime } from '@gugu/session-core/files';
import { createWatchService } from '../../../../../../../packages/session-core/src/services/fs-watch/impl/watch-service';
import type { WatchSink } from '../../../../../../../packages/session-core/src/services/fs-watch/impl/backend';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ open: new Map<string, unknown>(), acquire: vi.fn() }));

vi.mock('@main/core/search/workspace-file-index-service', () => ({
  workspaceFileIndexService: { onWorkspaceActivated: vi.fn(), onWorkspaceDeactivated: vi.fn() },
}));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('@main/core/projects/project-manager', () => ({
  projectManager: { getProject: (id: string) => mocks.open.get(id) },
}));
vi.mock('@main/core/runtime/runtime-manager', () => ({ runtimeManager: { acquire: mocks.acquire } }));
vi.mock('@main/core/sessions/session-builder', () => ({ buildSessionFromWorkspace: vi.fn(), emitSessionProvisionProgress: vi.fn() }));
vi.mock('@main/lib/logger', () => {
  const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => log };
  return { log };
});

const { WorkspaceBootstrapService } = await import('./workspace-bootstrap-service');

const OLD_SESSION_HOME = '89648ac1-68dd-4d63-b473-b83eeee942e7';

/** 只回答这一问要的那两行:会话行、工作区行。 */
function fakeDb() {
  const rows = [
    [{ id: 'session-1', projectId: OLD_SESSION_HOME, workspaceId: 'ws-1', config: { version: '1', type: 'acp', agentDisplayName: 'late-cooks-wave' } }],
    [{ id: 'ws-1', type: 'local', kind: null, path: '/root/.config/咕咕/task-home', config: null }],
  ];
  let call = 0;
  const chain = { from: () => chain, where: () => chain, limit: async () => rows[call++] ?? [] };
  return { select: () => chain } as never;
}

describe('ensureWorkspaceSetupForSession on a machine that was just upgraded and restarted', () => {
  it('opens a project that is not open yet, then sets the workspace up', async () => {
    mocks.open.clear();
    const provider = { repoPath: '/root/.config/咕咕/task-home' };
    const openOnDemand = vi.fn(async (id: string) => {
      mocks.open.set(id, provider);
      return provider as never;
    });
    const service = new WorkspaceBootstrapService(fakeDb(), openOnDemand);
    const setup = vi.spyOn(service, 'ensureWorkspaceSetup').mockResolvedValue({ success: true, data: {} } as never);

    await service.ensureWorkspaceSetupForSession('session-1');

    expect(openOnDemand).toHaveBeenCalledWith(OLD_SESSION_HOME);
    expect(setup).toHaveBeenCalledTimes(1);
    expect(setup.mock.calls[0]![2]).toBe(provider);
  });

  it('does not reopen a project that is already open', async () => {
    mocks.open.clear();
    const provider = { repoPath: '/x' };
    mocks.open.set(OLD_SESSION_HOME, provider);
    const openOnDemand = vi.fn();
    const service = new WorkspaceBootstrapService(fakeDb(), openOnDemand);
    vi.spyOn(service, 'ensureWorkspaceSetup').mockResolvedValue({ success: true, data: {} } as never);

    await service.ensureWorkspaceSetupForSession('session-1');

    expect(openOnDemand).not.toHaveBeenCalled();
  });

  it('still says the project is missing when it cannot be opened (no such row, folder gone)', async () => {
    mocks.open.clear();
    const service = new WorkspaceBootstrapService(fakeDb(), async () => null);
    await expect(service.ensureWorkspaceSetupForSession('session-1')).rejects.toThrow(`Project ${OLD_SESSION_HOME} not found`);
  });
});

it('returns the actual missing workspace path after the real filesystem rejects the directory', async () => {
  const directory = canonicalPath(await mkdtemp(join(tmpdir(), 'gugu-workspace-gone-')));
  await rmdir(directory);
  const files = new FilesRuntime();
  const release = vi.fn();
  mocks.acquire.mockResolvedValue({ value: { files }, release });
  try {
    const service = new WorkspaceBootstrapService(fakeDb());
    const result = await service.ensureWorkspaceSetup(
      { id: 'missing-local-folder', type: 'local', kind: 'path', path: directory },
      { id: 'task', title: 'Task' },
      { projectId: 'fixture', repoPath: directory } as never,
    );
    expect(result).toEqual({ success: false, error: { type: 'workspace-folder-missing', path: directory } });
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await files.dispose();
    mocks.acquire.mockReset();
  }
});

it('a home workspace watches only the requested file and drops its last native lease', async () => {
  const { createWorkspaceFactory } = await import('./workspace-factory');
  const home = canonicalPath(await mkdtemp(join(tmpdir(), 'workspace-home-')));
  const live = new Map<string, WatchSink>();
  const watcher = createWatchService({ backend: {
    async subscribe(key, sink, scope) {
      const id = JSON.stringify({ root: key.root, recursive: key.recursive });
      live.set(id, sink);
      scope.add(() => { live.delete(id); });
    },
  } });
  const files = Object.assign(new FilesRuntime({ watcher }), { path });
  const release = vi.fn();
  const create = createWorkspaceFactory('home', {
    session: { id: 's', title: 'Home' }, projectId: 'p', projectPath: home, workDir: home,
    workspaceRuntime: { manager: { acquire: async () => ({ value: { files }, release }) } },
    settings: { get: async () => ({}), getDefaultBranch: async () => 'main' },
  } as unknown as import('./workspace-factory').WorkspaceFactoryContext);
  const { workspaceRegistry } = await import('./workspace-registry');
  const { workspaceFileIndexService } = await import('../search/workspace-file-index-service');
  const { workspace } = await workspaceRegistry.acquire('home', 'p', create, { retain: false });
  try {
    expect(workspaceRegistry.refCount('home')).toBe(0);
    expect(workspaceFileIndexService.onWorkspaceActivated).not.toHaveBeenCalled();
    await workspace.fileSystem.exists(join(home, 'read-once'));
    expect(await workspace.git()).toBeUndefined();
    expect([...live.keys()]).toEqual([]);

    const mounted = await workspaceRegistry.acquire('home', 'p', create);
    expect(mounted.workspace).toBe(workspace);
    expect(workspaceFileIndexService.onWorkspaceActivated).toHaveBeenCalledOnce();
    expect(live.size).toBe(0);
    const selected = join(home, 'selected.md');
    const first = vi.fn();
    const second = vi.fn();
    const ended = vi.fn();
    const off = await workspace.watchPath(selected, 'file', first, ended);
    const last = await workspace.watchPath(selected, 'file', second, ended);
    const id = JSON.stringify({ root: home, recursive: false });
    expect([...live.keys()]).toEqual([id]);
    off();
    const sink = live.get(id)!;
    for (let batch = 0; batch < 100; batch++) {
      sink.events(Array.from({ length: 1000 }, (_, i) => ({ kind: 'create' as const, path: join(home, 'temporary-' + batch + '-' + i) })));
    }
    sink.events([{ kind: 'delete', path: selected }]);
    await vi.waitFor(() => expect(second).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(second).toHaveBeenCalledWith({ kind: 'changes', changes: [{ path: selected, kind: 'delete', entryType: 'unknown' }] });
    expect(first).not.toHaveBeenCalled();
    last();
    await vi.waitFor(() => expect(live.size).toBe(0));
    expect(ended).not.toHaveBeenCalled();
    await workspace.watchPath(selected, 'file', second, ended);
    await workspaceRegistry.teardown('home', 'detach');
    expect(ended).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(live.size).toBe(0));

    const folder = join(home, 'temporarily-absent');
    const remounted = await workspaceRegistry.acquire('home', 'p', create);
    const hear = vi.fn();
    const drop = await remounted.workspace.watchPath(folder, 'folder', hear, ended);
    try {
      expect([...live.keys()]).toEqual([id]);
      await mkdir(folder);
      live.get(id)!.events([{ kind: 'create', path: folder }]);
      await vi.waitFor(() => expect(hear).toHaveBeenCalledWith({ kind: 'resync' }));
      const update = { kind: 'update' as const, path: join(folder, 'memo.txt') };
      live.get(JSON.stringify({ root: folder, recursive: true }))!.events([update]);
      await vi.waitFor(() => expect(hear).toHaveBeenCalledWith({
        kind: 'changes', changes: [{ ...update, entryType: 'unknown' }],
      }));
    } finally {
      drop();
      await rmdir(folder);
    }
    await vi.waitFor(() => expect(live.size).toBe(0));
  } finally {
    await workspaceRegistry.teardown('home', 'detach');
    await files.dispose();
    await watcher.dispose();
    await rmdir(home);
  }
});
