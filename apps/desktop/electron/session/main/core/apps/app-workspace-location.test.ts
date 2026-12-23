import * as os from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { folderWorkspace } from '@shared/extensions/app-runtime-protocol';
import { localRootOf } from './app-workspace-location';
import { setWindowWorkspaceRequest } from './app-workspace-account';
import { selectWindowApps } from './apps-root';

vi.mock('electron', () => ({ app: { getPath: () => '/window' } }));
vi.mock('./apps-service', () => ({ AppsService: class {} }));

const hooks = vi.hoisted(() => ({
  isThisDevice: vi.fn<(deviceId: string) => Promise<boolean>>(),
  resolve: vi.fn(),
}));
vi.mock('@main/core/sessions/session-family', () => ({ otherMachines: () => ({ isThisDevice: hooks.isThisDevice }) }));
vi.mock('@main/core/session-timeline/create-session', () => ({ resolveProjectWorkspace: hooks.resolve }));

beforeEach(() => vi.resetAllMocks());

// A group's folder is `folder:<device>/<path>`: on this computer, its path, in the engine's path registry.
describe('a group folder named by an App', () => {
  it('reads a folder on this computer at its path', async () => {
    const root = canonicalPath(os.tmpdir());
    hooks.isThisDevice.mockResolvedValue(true);
    hooks.resolve.mockResolvedValue({ ok: true, value: { projectId: 'p1', repositoryWorkspaceId: 'w1' } });
    expect(await localRootOf({ workspace: folderWorkspace('d1', root) })).toEqual({ workspaceRoot: root, projectId: 'p1', workspaceId: 'w1' });
    expect(hooks.isThisDevice).toHaveBeenCalledWith('d1');
    expect(hooks.resolve).toHaveBeenCalledWith({ projectPath: root });
  });

  it('uses the account registry for local mounts without opening the window database', async () => {
    const root = canonicalPath(os.tmpdir());
    const place = { workspace: folderWorkspace('d1', root) };
    const resolve = vi.fn().mockResolvedValue({ projectId: 'p', workspaceId: 'w' });
    vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '1');
    vi.stubEnv('GUGU_SERVER_MODE', '0');
    selectWindowApps('a');
    setWindowWorkspaceRequest(resolve);
    try {
      hooks.isThisDevice.mockResolvedValue(true);
      await expect(localRootOf(place)).resolves.toEqual({ workspaceRoot: root, projectId: 'p', workspaceId: 'w' });
      expect(resolve).toHaveBeenCalledWith({ kind: 'folder', accountId: 'a', deviceId: 'd1', path: root });
      resolve.mockRejectedValueOnce(new Error('account changed'));
      await expect(localRootOf(place)).rejects.toThrow('account changed');
      hooks.isThisDevice.mockResolvedValue(false);
      await expect(localRootOf(place)).rejects.toThrow('another computer');
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(hooks.resolve).not.toHaveBeenCalled();
    } finally {
      setWindowWorkspaceRequest(null);
      selectWindowApps(null);
      vi.unstubAllEnvs();
    }
  });

  it('a folder on another computer is not-found here', async () => {
    hooks.isThisDevice.mockResolvedValue(false);
    await expect(localRootOf({ workspace: folderWorkspace('d2', '/srv/x') })).rejects.toMatchObject({ code: 'not-found' });
    expect(hooks.resolve).not.toHaveBeenCalled();
  });
});
