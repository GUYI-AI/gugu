import * as os from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { folderWorkspace } from '@shared/extensions/app-runtime-protocol';
import { localRootOf } from './app-workspace-location';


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

  it('a folder on another computer is not-found here', async () => {
    hooks.isThisDevice.mockResolvedValue(false);
    await expect(localRootOf({ workspace: folderWorkspace('d2', '/srv/x') })).rejects.toMatchObject({ code: 'not-found' });
    expect(hooks.resolve).not.toHaveBeenCalled();
  });
});
