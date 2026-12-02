import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupFolderPreference, openGroupFolder, selectGroupCreationFolder, takeGroupCreationFolder } from './group-agent-folder';
const mocks = vi.hoisted(() => ({ inspect: vi.fn(), list: vi.fn(), bind: vi.fn(), create: vi.fn(), sync: vi.fn(), account: 'owner-a' }));
vi.mock('@/lib/ownSettings', () => ({ ownSettings: {}, updateOwnSettingsKey: vi.fn(), useOwnUserSetting: vi.fn() }));
vi.mock('@/lib/replica', () => ({ onAccountChange: vi.fn(), replicaAccount: () => ({ id: mocks.account }) }));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: () => ({ projects: { inspectProjectPath: mocks.inspect, listProjectFolders: mocks.list, bindProjectToGroup: mocks.bind } }) }));
vi.mock('@renderer/features/projects/project-link-deps', () => ({ projectLinkDeps: () => ({ createProjectOn: mocks.create }) }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { syncProjects: mocks.sync } }));
const folder = { workspaceId: 'workspace', projectId: 'existing', kind: 'root', path: '/test/folder' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.inspect.mockResolvedValue({ isDirectory: true, existingProject: { id: 'existing' } });
  mocks.list.mockResolvedValue({ success: true, data: [folder] });
  mocks.bind.mockResolvedValue({ success: true, data: {} });
  mocks.sync.mockResolvedValue(undefined);
});
describe('opening a group folder', () => {
  it('binds an existing project before it can be used by this group', async () => {
    await expect(openGroupFolder('group', 'computer', folder.path)).resolves.toEqual(folder);
    expect(mocks.bind).toHaveBeenCalledExactlyOnceWith('existing', 'group', null);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.sync).toHaveBeenCalledWith('computer');
  });
  it('rejects another group binding without selecting or publishing the folder', async () => {
    mocks.bind.mockResolvedValue({ success: false, error: { type: 'group-unavailable', message: 'Already bound to another group' } });
    await expect(openGroupFolder('group', 'computer', folder.path)).rejects.toThrow('Already bound to another group');
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it('also binds a newly created project and selects its root workspace', async () => {
    mocks.inspect.mockResolvedValue({ isDirectory: true });
    mocks.create.mockResolvedValue({ projectId: 'new', created: true });
    await expect(openGroupFolder('group', null, folder.path)).resolves.toEqual(folder);
    expect(mocks.bind).toHaveBeenCalledExactlyOnceWith('new', 'group', null);
  });
});

describe('folder handoff into the existing group agent form', () => {
  it('is one-use and scoped to both the account and group', () => {
    const choice = { ...folder, deviceId: 'computer' };
    mocks.account = 'owner-a';
    selectGroupCreationFolder('selected-group', choice);
    expect(takeGroupCreationFolder('other-group')).toBeUndefined();
    mocks.account = 'owner-b';
    expect(takeGroupCreationFolder('selected-group')).toBeUndefined();
    mocks.account = 'owner-a';
    expect(takeGroupCreationFolder('selected-group')).toEqual(choice);
    expect(takeGroupCreationFolder('selected-group')).toBeUndefined();
  });
});

describe('the remembered computer for a group', () => {
  const read = (settings: Record<string, unknown>) => groupFolderPreference(settings, 'group');
  it("falls back to the project group's computer remembered before groups had their own choice", () => {
    expect(read({ agent_create: { machine_by_project: { group: 'laptop' } } })).toEqual({ deviceId: 'laptop' });
    expect(read({ agent_create: { machine_by_project: { other: 'laptop' } } })).toBeUndefined();
  });
  it("prefers the group's own choice, including an explicit none", () => {
    const legacy = { agent_create: { machine_by_project: { group: 'laptop' } } };
    expect(read({ ...legacy, group_agent_folders: { group: { deviceId: 'desk', projectId: 'p', workspaceId: 'w' } } })).toEqual({ deviceId: 'desk', projectId: 'p', workspaceId: 'w' });
    expect(read({ ...legacy, group_agent_folders: { group: null } })).toBeNull();
  });
});
