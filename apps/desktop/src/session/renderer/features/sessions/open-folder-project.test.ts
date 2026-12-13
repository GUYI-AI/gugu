import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openFolderProject } from './open-folder-project';

// The engine as openFolderProject sees it: a folder that is already a project, whose store is whatever the test says.
const engine = vi.hoisted(() => ({
  store: undefined as { state: string; error?: string } | undefined,
  ensureProjectLoaded: vi.fn(),
}));

vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({
    projects: {
      inspectProjectPath: async () => ({ isDirectory: true, existingProject: { id: 'p1' } }),
      listProjectFolders: async () => ({ success: true, data: [{ kind: 'root', path: '/work', workspaceId: 'w1' }] }),
    },
  }),
}));
vi.mock('@renderer/lib/stores/app-state-ref', () => ({
  appState: {
    projects: {
      startProjectCreation: async () => ({ kind: 'existing', projectId: 'p1' }),
      ensureProjectLoaded: engine.ensureProjectLoaded,
      projects: { get: () => engine.store },
    },
  },
}));

describe('openFolderProject', () => {
  beforeEach(() => {
    engine.ensureProjectLoaded.mockReset();
  });

  it('opens again an existing project whose last open failed, now that its folder is there', async () => {
    // The folder was gone when the project was last opened: the store is left in its error phase until opened again.
    engine.store = { state: 'unmounted', error: '/work' };
    engine.ensureProjectLoaded.mockImplementation(async () => { engine.store = { state: 'mounted' }; });

    await expect(openFolderProject(null, '/work')).resolves.toMatchObject({ projectId: 'p1', folder: { workspaceId: 'w1' } });
    expect(engine.ensureProjectLoaded).toHaveBeenCalledWith('p1');
  });

  it('fails when the project still cannot be opened, instead of handing back a folder nothing can start in', async () => {
    engine.store = { state: 'unmounted', error: '/work' };
    engine.ensureProjectLoaded.mockResolvedValue(undefined);

    await expect(openFolderProject(null, '/work')).rejects.toThrow('/work');
  });
});
