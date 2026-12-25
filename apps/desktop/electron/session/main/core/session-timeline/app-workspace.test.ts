import { expect, it, vi } from 'vitest';
import { accountAppWorkspace } from './app-workspace';

const host = vi.hoisted(() => ({ draft: vi.fn(), session: vi.fn(), sessionProject: vi.fn() }));
vi.mock('../session-extension-services', async original => ({ ...await original<typeof import('../session-extension-services')>(), sessionProject: host.sessionProject }));
vi.mock('../settings/settings-service', () => ({ appSettingsService: { get: async () => ({ enabled: true, sound: false }) } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataAccountId: () => 'a' }));
vi.mock('../apps/app-agent-context', () => ({ agentSessionContext: host.session }));
vi.mock('../apps/app-files', () => ({ draftHere: host.draft }));

it('rejects a different account before looking up a task or touching a buffer', async () => {
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'session', sessionId: 's', includeAgent: true })).rejects.toThrow('Wrong account');
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'draft', workspace: 'session:s', id: 'x', text: null })).rejects.toThrow('Wrong account');
  expect(host.session).not.toHaveBeenCalled();
  expect(host.draft).not.toHaveBeenCalled();
});

it('uses the local resolver and preserves the identity of the requested workspace file', async () => {
  const ref = { workspace: 'session:s', id: 'local.txt' };
  host.draft.mockResolvedValueOnce('typed');
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'draft', ...ref })).resolves.toBe('typed');
  expect(host.draft).toHaveBeenCalledWith(ref, undefined);
  await accountAppWorkspace({ accountId: 'a', kind: 'session', sessionId: 's', includeAgent: true });
  expect(host.session).toHaveBeenCalledWith('s', true);
});

it('tells the window its own notification settings, and no other account\'s', async () => {
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'notifications' })).resolves.toEqual({ enabled: true, sound: false });
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'notifications' })).rejects.toThrow('Wrong account');
});

it('tells the window which project a task is in, and that it knows no such task', async () => {
  host.sessionProject.mockResolvedValueOnce({ projectId: 'p', archivedAt: null }).mockResolvedValueOnce(undefined);
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'sessionProject', sessionId: 's' })).resolves.toEqual({ projectId: 'p', archivedAt: null });
  expect(host.sessionProject).toHaveBeenCalledWith('s');
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'sessionProject', sessionId: 'gone' })).resolves.toBeNull();
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'sessionProject', sessionId: 's' })).rejects.toThrow('Wrong account');
});
