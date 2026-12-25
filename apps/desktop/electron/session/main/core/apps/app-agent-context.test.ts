import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import { agentSessionContext } from './app-agent-context';
import { localRootOf } from './app-workspace-location';

const host = vi.hoisted(() => ({
  record: vi.fn(), folder: vi.fn(), model: vi.fn(), name: vi.fn(), roster: vi.fn(),
}));
vi.mock('../session-extension-services', () => ({
  agentRecord: host.record, persistedWorkspacePath: host.folder, agentModel: host.model,
  agentName: host.name, appAgentRoster: host.roster,
}));

const root = canonicalPath(tmpdir());

describe('a session as an App call names it', () => {
  afterEach(() => { vi.resetAllMocks(); });

  it('uses one session row for the folder and the birth group', async () => {
    host.record.mockResolvedValue({ projectId: 'p', workspaceId: 'w', config: { birthChatId: 'chat' } });
    host.folder.mockResolvedValue(root);
    host.model.mockResolvedValue({ model: null, modelLabel: null });
    host.roster.mockResolvedValue(new Map([['task', 'user:agent']]));
    await expect(agentSessionContext('task', true)).resolves.toMatchObject({
      sessionId: 'task', projectId: 'p', workspaceId: 'w', workspaceRoot: root, model: null, modelLabel: null, birthChatId: 'chat', agentId: 'user:agent',
    });
    expect(host.record).toHaveBeenCalledExactlyOnceWith('task');
    expect(host.folder).toHaveBeenCalledExactlyOnceWith('w');
  });

  it('has no working folder to read when the session is not on this computer', async () => {
    host.record.mockResolvedValue(null);
    await expect(localRootOf({ workspace: sessionWorkspace('task') })).rejects.toMatchObject({ code: 'not-found' });
  });
});
