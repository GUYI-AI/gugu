import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectSessionsStore } from '../sessions/stores/project-sessions-store';
import { setPinnedToSidebar } from './sidebar-pin-actions';
import { withMountedSession } from './with-mounted-session';

const f = vi.hoisted(() => ({
  registry: new Map(), projects: new Map(), read: vi.fn(), toast: vi.fn(), mount: vi.fn(), pin: vi.fn(),
}));
vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getProjectManagerStore: () => ({ projects: f.projects, ensureMounted: f.mount }),
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: {
    get: (id: string) => f.registry.get(id),
    acquire: (id: string) => f.registry.set(id, { setSessionPinnedToSidebar: f.pin, sessions: new Map([[id, { data: { id } }]]) }),
  },
}));
vi.mock('@renderer/lib/ipc', () => ({
  onMachineEvent: () => () => {},
  rpc: { sessions: { getSessionsForProject: f.read }, sessionCreate: { getProjectWorkspaces: async () => [] } },
}));
vi.mock('../sessions/stores/session-store', () => ({ createUnprovisionedSession: (data: unknown) => ({ data }) }));
vi.mock('../sessions/workspace-backend/workspace-backend', () => ({ workspaceEvents: { on: () => () => {} } }));
vi.mock('../sessions/stores/workspace-registry', () => ({}));
vi.mock('../sessions/stores/terminal-registry', () => ({}));
vi.mock('../sessions/machine-unavailable-label', () => ({ machineUnavailableLabel: () => null }));
vi.mock('../remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { device: () => null } }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => 'device' } }));
vi.mock('@renderer/lib/machine-clients', () => ({ machineLinkState: () => 'open' }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: f.toast }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }));

vi.mock('../chats/open-chat', () => ({}));
vi.mock('../sessions/open-session-in-session', () => ({}));
vi.mock('@renderer/lib/stores/app-state-ref', () => ({}));
vi.mock('./inner-sidebar-anchor', () => ({}));

let manager: ProjectSessionsStore;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const action = vi.fn();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  manager = new ProjectSessionsStore('p', { pullRequestRepositoryUrl: null } as never, {} as never);
  f.mount.mockImplementation(async () => {
    if (f.projects.has('p')) return;
    f.projects.set('p', { mountedProject: { sessionManager: manager } });
    await manager.loadSessions();
  });
  f.read.mockRejectedValueOnce(new Error('temporarily down')).mockResolvedValue([{ id: 'task' }, { id: 'other' }]);
});

afterEach(() => {
  manager.dispose();
  f.projects.clear();
  f.registry.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function firstFailure() {
  withMountedSession('p', 'task', action);
  await flush();
  expect(manager.listState).toBe('failed');
  expect(f.toast).toHaveBeenCalledOnce();
  expect(f.read).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
}

it('shares a fresh list on another explicit action, running each requested row only once', async () => {
  await firstFailure();
  withMountedSession('p', 'task', action);
  withMountedSession('p', 'task', action);
  withMountedSession('p', 'other', action);
  await flush();
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(action.mock.calls.map(([row]) => row.data.id)).toEqual(['task', 'other']);
  expect(f.toast).toHaveBeenCalledOnce();
  withMountedSession('p', 'task', action);
  expect(action).toHaveBeenCalledTimes(3);
  expect(f.read).toHaveBeenCalledTimes(2);
});

it('ends a failed retry without acting; the next request can try again', async () => {
  await firstFailure();
  f.read.mockRejectedValueOnce(new Error('still down'));
  withMountedSession('p', 'task', action);
  await flush();
  expect(action).not.toHaveBeenCalled();
  expect(f.toast).toHaveBeenCalledTimes(2);
  withMountedSession('p', 'task', action);
  await flush();
  expect(f.read).toHaveBeenCalledTimes(3);
  expect(action).toHaveBeenCalledOnce();
});

it('does not run a late action after the project was unmounted', async () => {
  await firstFailure();
  withMountedSession('p', 'task', action);
  f.projects.clear();
  await flush();
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(action).not.toHaveBeenCalled();
});

it('says a row is gone only after a successful read that omits it', async () => {
  await firstFailure();
  withMountedSession('p', 'gone', action);
  await flush();
  expect(f.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'session.remoteActionMissing' }));
  expect(action).not.toHaveBeenCalled();
});

it('only writes a pin on the second, explicit request, not on a retry timer or twice on a double click', async () => {
  f.pin.mockResolvedValue(undefined);
  setPinnedToSidebar('p', 'task', true);
  await flush();
  expect(f.pin).not.toHaveBeenCalled();
  expect(f.toast).toHaveBeenCalledOnce();
  setPinnedToSidebar('p', 'task', true);
  setPinnedToSidebar('p', 'task', true);
  await flush();
  expect(f.pin).toHaveBeenCalledExactlyOnceWith('task', true);
  expect(f.read).toHaveBeenCalledTimes(2);
});

it('does not schedule another read after a successful first mount', async () => {
  f.read.mockReset().mockResolvedValue([{ id: 'task' }]);
  withMountedSession('p', 'task', action);
  await flush();
  expect(action).toHaveBeenCalledOnce();
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.toast).not.toHaveBeenCalled();
});
