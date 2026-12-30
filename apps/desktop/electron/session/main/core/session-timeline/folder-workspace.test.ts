import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveProjectWorkspace = vi.hoisted(() => vi.fn());
vi.mock('./create-session', () => ({ resolveProjectWorkspace }));
const { resolveFolderWorkspace } = await import('./folder-workspace');

beforeEach(() => resolveProjectWorkspace.mockReset());

describe('a folder of this machine as a working copy', () => {
  it('is found or registered once while asked twice at once (a list and a watch of the same folder)', async () => {
    let answer: (value: unknown) => void = () => {};
    resolveProjectWorkspace.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const both = Promise.all([resolveFolderWorkspace('/srv/a/'), resolveFolderWorkspace('/srv/a')]);
    answer({ ok: true, value: { projectId: 'p', repositoryWorkspaceId: 'w' } });
    expect(await both).toEqual([{ projectId: 'p', workspaceId: 'w' }, { projectId: 'p', workspaceId: 'w' }]);
    expect(resolveProjectWorkspace).toHaveBeenCalledTimes(1);
    expect(resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/srv/a' });
  });

  it('is asked anew once the last answer is in, and says why it is not one', async () => {
    resolveProjectWorkspace.mockResolvedValueOnce({ ok: false, error: { type: 'project_not_found', message: '/srv/b is in no project' } });
    await expect(resolveFolderWorkspace('/srv/b')).rejects.toThrow('/srv/b is in no project');
    resolveProjectWorkspace.mockResolvedValueOnce({ ok: true, value: { projectId: 'p', repositoryWorkspaceId: 'w' } });
    await expect(resolveFolderWorkspace('/srv/b')).resolves.toEqual({ projectId: 'p', workspaceId: 'w' });
    expect(resolveProjectWorkspace).toHaveBeenCalledTimes(2);
  });
});
