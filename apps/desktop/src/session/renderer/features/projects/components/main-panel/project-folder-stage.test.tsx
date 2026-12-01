// @vitest-environment jsdom
import { receivedCanonicalPath } from '@gugu/session-shared/canonical-path';
import { act, useLayoutEffect, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostConnectionState } from '@renderer/features/remote-hosts/connection-status';
import type { ProjectFolderCard } from './project-folder-card';
import type { ProjectFoldersState, ShownFolder } from './project-folders';
import { useProjectFolderStage, type ProjectFolderStage } from './project-folder-stage';

const mocks = vi.hoisted(() => ({
  folders: vi.fn<() => ProjectFoldersState>(),
  deviceState: vi.fn<(id: string) => HostConnectionState>(),
  wake: vi.fn<(id: string) => Promise<boolean>>(),
  pick: vi.fn<(id: string, path: string) => Promise<string | null>>(),
  pickLocal: vi.fn<() => Promise<string | null>>(),
  ensureMounted: vi.fn<(ids: readonly string[]) => void>(),
  toast: vi.fn(),
}));

vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}));
vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getProjectStore: () => undefined,
  projectDisplayName: () => 'Project',
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  sidebarStore: {
    rowProjectIdOf: (id: string) => id,
    projectMembersOf: () => ['local-project', 'remote-project'],
    placement: { entries: new Map() },
  },
}));
vi.mock('@renderer/features/projects/stores/account-projects-store', () => ({
  accountProjectsStore: { projectOfLocal: () => undefined },
}));
vi.mock('@renderer/features/projects/stores/project-groups-store', () => ({ projectGroupsStore: { refreshAll: () => {} } }));
vi.mock('@renderer/lib/machine-routing', () => ({
  machineRegistry: { machineOf: (projectId: string) => projectId === 'remote-project' ? 'remote' : undefined },
}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    device: (id: string) => ({ label: id }),
    connectionState: mocks.deviceState,
    pickableMachineIds: () => ['remote'],
    start: () => {},
    wakeCloudComputer: mocks.wake,
    pickFolder: mocks.pick,
  },
}));
vi.mock('@renderer/features/remote-hosts/use-new-session-machine', () => ({
  remoteChoice: (id: string) => ({ id, label: id, isLocal: false, isOnline: true }),
}));
vi.mock('@renderer/features/remote-hosts/machine-picker', () => ({ MachinePicker: () => null }));
vi.mock('@renderer/features/projects/hooks/use-ensure-mounted', () => ({ useEnsureMounted: mocks.ensureMounted }));
vi.mock('@renderer/features/sessions/use-machine-create-target', () => ({ useMachineCreateContext: () => null }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => () => {} }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { app: { openSelectDirectoryDialog: mocks.pickLocal } } }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: mocks.toast }));
vi.mock('@/lib/agentCreateDefaults', () => ({ readAgentCreateDefaults: async () => ({ machineByProject: {} }) }));
vi.mock('./project-folders', () => ({ MAX_PROJECT_FOLDERS: 20, useProjectFolders: mocks.folders }));
vi.mock('./project-folder-card', () => ({
  ProjectFolderCard: ({ folders }: ComponentProps<typeof ProjectFolderCard>) =>
    folders.folders?.map((folder) => (
      <button key={folder.workspaceId} onClick={() => folders.choose(folder.workspaceId)}>{folder.workspaceId}</button>
    )),
  shortHome: (path: string) => path,
}));

const folder = (index: number, deviceId: string | null = null): ShownFolder => ({
  deviceId,
  workspaceId: `folder-${index}`,
  projectId: deviceId ? 'remote-project' : 'local-project',
  kind: 'root',
  path: receivedCanonicalPath(`/project/${index}`),
  branch: null,
  sessionIds: [],
  attachedAt: null,
  offline: false,
});
const defaultFolders = (): ProjectFoldersState => ({
  folders: [folder(1), folder(2, 'remote')],
  loadError: false,
  unanswered: [],
  chosen: folder(1),
  fresh: undefined,
  choose: vi.fn<ProjectFoldersState['choose']>(),
  reload: vi.fn<ProjectFoldersState['reload']>(),
  attach: vi.fn<ProjectFoldersState['attach']>().mockResolvedValue({ ok: true, folder: folder(3, 'remote') }),
  detach: vi.fn<ProjectFoldersState['detach']>().mockResolvedValue(true),
});

const onChosen = vi.fn<(selected: ShownFolder) => void>();
function Probe({ report }: { report: (value: ProjectFolderStage) => void }) {
  const stage = useProjectFolderStage('local-project', { onChosen });
  useLayoutEffect(() => report(stage), [stage, report]);
  return stage.card;
}

describe('project folder stage', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let stage: ProjectFolderStage;
  let folders: ProjectFoldersState;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    folders = defaultFolders();
    mocks.folders.mockReturnValue(folders);
    mocks.deviceState.mockReturnValue('connected');
    mocks.wake.mockResolvedValue(true);
    mocks.pick.mockResolvedValue('/new/folder');
    mocks.pickLocal.mockResolvedValue('/new/local-folder');
    host = document.createElement('div');
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  async function render() {
    await act(async () => root.render(<Probe report={(value) => { stage = value; }} />));
  }

  it('uses the chosen folder machine and that machine’s member project for new tasks', async () => {
    await render();
    expect(stage.executionDevice).toBeNull();
    expect(stage.targetProjectId).toBe('local-project');

    await act(async () => { host.querySelectorAll('button')[1]?.click(); });

    expect(folders.choose).toHaveBeenCalledExactlyOnceWith('folder-2');
    expect(onChosen).toHaveBeenCalledExactlyOnceWith(folder(2, 'remote'));
    expect(stage.executionDevice).toBe('remote');
    expect(stage.targetProjectId).toBe('remote-project');
    expect(mocks.ensureMounted).toHaveBeenLastCalledWith(['local-project', 'remote-project']);
  });

  it('refuses a local attachment before opening the directory picker when the project is full', async () => {
    folders.folders = Array.from({ length: 20 }, (_, index) => folder(index));
    await render();

    await expect(stage.pickAndAttach(null)).resolves.toBe(false);
    expect(mocks.pickLocal).not.toHaveBeenCalled();
    expect(folders.attach).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ tier: 'error', title: 'projects.folders.errorFull' });
  });

  it('wakes a sleeping host before picking and attaches to its existing member project', async () => {
    mocks.deviceState.mockReturnValue('asleep');
    await render();

    await expect(stage.pickAndAttach('remote')).resolves.toBe(true);
    expect(mocks.wake).toHaveBeenCalledExactlyOnceWith('remote');
    expect(mocks.pick).toHaveBeenCalledExactlyOnceWith('remote', '~');
    expect(mocks.wake).toHaveBeenCalledBefore(mocks.pick);
    expect(folders.attach).toHaveBeenCalledExactlyOnceWith('remote-project', '/new/folder');
  });

  it('keeps the stage and attachment unchanged when the remote host declines wakeup', async () => {
    mocks.deviceState.mockReturnValue('asleep');
    mocks.wake.mockResolvedValue(false);
    await render();

    await expect(stage.pickAndAttach('remote')).resolves.toBe(false);
    expect(mocks.wake).toHaveBeenCalledExactlyOnceWith('remote');
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(folders.attach).not.toHaveBeenCalled();
    expect(stage.executionDevice).toBeNull();
  });
});
