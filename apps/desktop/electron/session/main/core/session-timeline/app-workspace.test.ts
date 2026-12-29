import { expect, it, vi } from 'vitest';
import { accountAppWorkspace } from './app-workspace';

const host = vi.hoisted(() => ({ draft: vi.fn(), session: vi.fn() }));
vi.mock('../settings/settings-service', () => ({ appSettingsService: { get: async () => ({ enabled: true, sound: false }) } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataAccountId: () => 'a' }));
vi.mock('../apps/app-agent-context', () => ({ agentSessionContext: host.session }));
vi.mock('../apps/app-files', () => ({ draftHere: host.draft, draftCall: (call: object) => call }));

it('rejects a different account before looking up a task or touching a buffer', async () => {
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'session', sessionId: 's', includeAgent: true })).rejects.toThrow('Wrong account');
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'draft', workspace: 'session:s', id: 'x', call: { text: null } })).rejects.toThrow('Wrong account');
  expect(host.session).not.toHaveBeenCalled();
  expect(host.draft).not.toHaveBeenCalled();
});

it('uses the local resolver and preserves the identity of the requested workspace file', async () => {
  const ref = { workspace: 'session:s', id: 'local.txt' };
  host.draft.mockResolvedValueOnce('typed');
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'draft', ...ref, call: {} })).resolves.toBe('typed');
  expect(host.draft).toHaveBeenCalledWith(ref, {});
  await accountAppWorkspace({ accountId: 'a', kind: 'session', sessionId: 's', includeAgent: true });
  expect(host.session).toHaveBeenCalledWith('s', true);
});

it('tells the window its own notification settings, and no other account\'s', async () => {
  await expect(accountAppWorkspace({ accountId: 'a', kind: 'notifications' })).resolves.toEqual({ enabled: true, sound: false });
  await expect(accountAppWorkspace({ accountId: 'b', kind: 'notifications' })).rejects.toThrow('Wrong account');
});
