import * as os from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { localRootOf } from './app-workspace-location';

const hooks = vi.hoisted(() => ({
  localProjectOf: vi.fn<(id: string) => Promise<string>>(),
  rootFolder: vi.fn<(localId: string) => Promise<{ workspaceId: string; path: string } | undefined>>(),
}));
vi.mock('@main/core/projects/project-public-id', () => ({ machineLocalProjectOf: hooks.localProjectOf }));
vi.mock('@main/core/projects/operations/project-folders', () => ({ projectRootFolder: hooks.rootFolder }));

beforeEach(() => vi.resetAllMocks());

// `project:<id>` in the App API is the project's id, the same an agent says (its project group's chat id): this computer's
// own row is found for it here, and the row's id never works in its place.
describe('a project\'s root folder named by an App', () => {
  it('resolves the project group id to this computer\'s row and its root', async () => {
    const root = canonicalPath(os.tmpdir());
    hooks.localProjectOf.mockResolvedValue('local-row');
    hooks.rootFolder.mockResolvedValue({ workspaceId: 'root-w', path: root });
    expect(await localRootOf({ workspace: 'project:chat-1' })).toEqual({ workspaceRoot: root, projectId: 'local-row', workspaceId: 'root-w' });
    expect(hooks.localProjectOf).toHaveBeenCalledWith('chat-1');
    expect(hooks.rootFolder).toHaveBeenCalledWith('local-row');
  });

  it('refuses this computer\'s row id as not-found, with the message naming the id to use', async () => {
    const refusal = 'project:local-row is this device\'s local id for "Docs", not a project id; use project:chat-1';
    hooks.localProjectOf.mockRejectedValue(new Error(refusal));
    await expect(localRootOf({ workspace: 'project:local-row' })).rejects.toMatchObject({ code: 'not-found', message: refusal });
    expect(hooks.rootFolder).not.toHaveBeenCalled();
  });
});
