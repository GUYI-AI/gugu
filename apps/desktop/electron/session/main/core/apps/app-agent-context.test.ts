import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import { agentSessionContext } from './app-agent-context';
import { setWindowWorkspaceRequest } from './app-workspace-account';
import { selectWindowApps, windowAppSelection } from './apps-root';
import { localRootOf } from './app-workspace-location';
import { sessionMachine } from './app-programs-elsewhere';
import { projectionSessionProject } from './projection-session';

const host = vi.hoisted(() => ({
  record: vi.fn(), folder: vi.fn(), model: vi.fn(), name: vi.fn(), roster: vi.fn(), project: vi.fn(),
}));
vi.mock('../session-extension-services', () => ({
  agentRecord: host.record, persistedWorkspacePath: host.folder, agentModel: host.model,
  agentName: host.name, appAgentRoster: host.roster, sessionProject: host.project,
}));
vi.mock('electron', () => ({ app: { getPath: () => '/window' } }));
vi.mock('./apps-service', () => ({ AppsService: class {} }));

const root = canonicalPath(tmpdir());
const facts = { sessionId: 'task', projectId: 'p', workspaceId: 'w', workspaceRoot: root, model: null, modelLabel: null };
const place = { workspace: sessionWorkspace('task') };

describe('App session workspaces in the account window', () => {
  beforeEach(() => { vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1'); vi.stubEnv('GUGU_SERVER_MODE', '0'); });
  afterEach(() => {
    setWindowWorkspaceRequest(null);
    selectWindowApps(null);
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it('keeps the selection only across repeated announcements of the same account', () => {
    selectWindowApps('a');
    const first = windowAppSelection();
    expect(first).toEqual({ accountId: 'a' });
    expect(selectWindowApps('a')).toBe(false);
    expect(windowAppSelection()).toBe(first);
    selectWindowApps('b');
    selectWindowApps('a');
    expect(windowAppSelection()).not.toBe(first);
    selectWindowApps(null);
    expect(windowAppSelection()).toBeNull();
  });

  it('uses one session row for the folder and the birth group on the account host', async () => {
    vi.stubEnv('GUGU_SERVER_MODE', '1');
    host.record.mockResolvedValue({ projectId: 'p', workspaceId: 'w', config: { birthChatId: 'chat' } });
    host.folder.mockResolvedValue(root);
    host.model.mockResolvedValue({ model: null, modelLabel: null });
    host.roster.mockResolvedValue(new Map([['task', 'user:agent']]));
    await expect(agentSessionContext('task', true)).resolves.toMatchObject({ ...facts, birthChatId: 'chat', agentId: 'user:agent' });
    expect(host.record).toHaveBeenCalledExactlyOnceWith('task');
    expect(host.folder).toHaveBeenCalledExactlyOnceWith('w');
  });

  it('reads a real local directory and locates the task without opening a window database', async () => {
    selectWindowApps('a');
    const resolve = vi.fn().mockResolvedValue(facts);
    setWindowWorkspaceRequest(resolve);
    await expect(localRootOf(place)).resolves.toEqual({ projectId: 'p', workspaceId: 'w', workspaceRoot: root });
    await expect(sessionMachine('task')).resolves.toBeNull();
    expect(resolve).toHaveBeenCalledWith({ kind: 'session', accountId: 'a', sessionId: 'task', includeAgent: false });
    expect(host.record).not.toHaveBeenCalled();
  });

  it('asks the account which project a task is in, for an App that uses its web page, and refuses one that ended', async () => {
    selectWindowApps('a');
    const resolve = vi.fn().mockResolvedValueOnce({ projectId: 'p', archivedAt: null }).mockResolvedValueOnce({ projectId: 'p', archivedAt: '2026-12-25' }).mockResolvedValueOnce(null);
    setWindowWorkspaceRequest(resolve);
    await expect(projectionSessionProject('task')).resolves.toBe('p');
    expect(resolve).toHaveBeenCalledWith({ kind: 'sessionProject', accountId: 'a', sessionId: 'task' });
    await expect(projectionSessionProject('task')).rejects.toThrow('task has ended');
    await expect(projectionSessionProject('gone')).rejects.toThrow('task has ended');
    expect(host.project).not.toHaveBeenCalled();
  });

  it('rejects an old answer even after switching back to the original account', async () => {
    selectWindowApps('a');
    const pending = Promise.withResolvers<typeof facts>();
    setWindowWorkspaceRequest(() => pending.promise);
    const reading = agentSessionContext('task');
    selectWindowApps('b');
    selectWindowApps('a');
    pending.resolve(facts);
    await expect(reading).rejects.toThrow(/account changed/i);
    expect(host.record).not.toHaveBeenCalled();
  });

  it('preserves a missing folder, an account refusal and a sign-out as three distinct outcomes', async () => {
    selectWindowApps('a');
    const resolve = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('request refused'));
    setWindowWorkspaceRequest(resolve);
    await expect(localRootOf(place)).rejects.toMatchObject({ code: 'not-found' });
    await expect(localRootOf(place)).rejects.toThrow('request refused');
    selectWindowApps(null);
    await expect(agentSessionContext('task')).rejects.toThrow(/account/i);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(host.record).not.toHaveBeenCalled();
  });
});
