import { beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveListedSession, renameListedSession } from './listed-session-actions';

const mocks = vi.hoisted(() => ({
  device: { isOnline: true, directTerminal: false } as { isOnline: boolean; directTerminal: boolean; cloudComputer?: 'asleep' },
  listed: [] as Array<{ deviceId: string; summary: { conversationId: string; projectId: string; parentConversationId: string | null } }>,
  agents: {} as Record<string, string>,
  mounted: vi.fn(),
  confirm: vi.fn(),
  archiveNow: vi.fn(),
  undo: vi.fn(),
  modal: vi.fn(),
  leave: vi.fn(),
  cloudArchive: vi.fn(async (_id: string, _options: { leaveGroups: boolean }) => {}),
}));

vi.mock('@/lib/agents/cloudArchival', () => ({ archiveAgentInCloud: mocks.cloudArchive, restoreAgentInCloud: vi.fn() }));
vi.mock('@/lib/userFacingError', () => ({ messageForUser: String }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    device: () => mocks.device,
    session: (_machine: string, id: string) => ({ title: id, agent: mocks.agents[id] ? { userId: mocks.agents[id] } : null }),
    allListedSessions: () => mocks.listed,
  },
}));
vi.mock('@renderer/features/sidebar/with-mounted-session', () => ({ withMountedSession: mocks.mounted }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: (id: string) => (id === 'local' ? null : 'dev-1') } }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.modal }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }));
vi.mock('@renderer/utils/logger', () => ({ log: { error: vi.fn() } }));
vi.mock('./archive-session-flow', () => ({ archiveSessionNow: mocks.archiveNow, confirmArchive: mocks.confirm }));
vi.mock('./archive-undo-toast', () => ({ offerArchiveUndo: mocks.undo }));
vi.mock('./archived-toast-hint', () => ({ ArchivedToastHint: () => null }));
vi.mock('./leave-session-view', () => ({ leaveSessionView: mocks.leave }));
vi.mock('./stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => undefined } }));

const here = vi.fn();
const answer = (withChildren: boolean, removeSocialIdentity: boolean) => mocks.confirm.mock.lastCall![0].proceed(withChildren, removeSocialIdentity);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks, { device: { isOnline: true, directTerminal: false }, listed: [], agents: { s: 'agent-s', child: 'agent-child' } });
});

describe('a session on a computer that can be asked', () => {
  it.each(['local', 'project'])('takes the entry\'s own archive and rename (%s)', (project) => {
    archiveListedSession(project, 's', here);
    expect(mocks.mounted).toHaveBeenCalledWith(project, 's', here);
    expect(mocks.confirm).not.toHaveBeenCalled();
    renameListedSession(project, 's', here);
    expect(here).toHaveBeenCalled();
  });
});

describe('a session whose computer is away', () => {
  it.each([['asleep', 'asleep' as const], ['off', undefined]])('is archived in the cloud as soon as confirmed (%s)', async (_name, cloudComputer) => {
    mocks.device = { isOnline: false, directTerminal: false, cloudComputer };
    mocks.listed = [{ deviceId: 'dev-1', summary: { conversationId: 'child', projectId: 'project', parentConversationId: 's' } }];
    const then = vi.fn();
    archiveListedSession('project', 's', here, { then });
    expect(mocks.confirm.mock.lastCall![0].childCount).toBe(1);
    answer(true, true);
    expect(then).toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.undo).toHaveBeenCalledWith(2, expect.any(Function), expect.anything()));
    expect(mocks.cloudArchive.mock.calls).toEqual([['agent-child', { leaveGroups: true }], ['agent-s', { leaveGroups: true }]]);
    expect(mocks.mounted).not.toHaveBeenCalled();
    expect(here).not.toHaveBeenCalled();
  });

  it('leaves a session with no agent to its computer', async () => {
    mocks.device.isOnline = false;
    mocks.agents = {};
    archiveListedSession('project', 's', here, { withChildrenChoice: false });
    answer(false, false);
    await vi.waitFor(() => expect(mocks.mounted).toHaveBeenCalledWith('project', 's', expect.any(Function)));
    expect(mocks.cloudArchive).not.toHaveBeenCalled();
    renameListedSession('project', 's', here);
    expect(here).toHaveBeenCalled();
    expect(mocks.modal).not.toHaveBeenCalled();
  });

  it('renames the agent in the cloud', () => {
    mocks.device.isOnline = false;
    renameListedSession('project', 's', here);
    expect(mocks.modal).toHaveBeenCalledWith('renameSessionModal', expect.objectContaining({ currentTitle: 's', rename: expect.any(Function) }));
    expect(here).not.toHaveBeenCalled();
  });
});
