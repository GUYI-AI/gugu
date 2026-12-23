import { expect, it, vi } from 'vitest';
import { accountWorkspace } from './account-workspace';

const current = vi.hoisted(() => ({ home: { accountId: 'a', deviceId: 'd' }, invoke: vi.fn(), resolve: vi.fn() }));
vi.mock('@/lib/devices/accountProcessHome', () => ({ accountProcessHome: { home: () => current.home } }));
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => ({ user: { id: 'a' } }) }));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: (machine: unknown) => {
  expect(machine).toBeNull();
  return { sessionTimeline: { accountAppWorkspace: current.invoke, resolveFolderWorkspace: current.resolve } };
} }));

it('registers only the selected computer’s folders and rejects a late reply after switching back', async () => {
  const request = { kind: 'folder', accountId: 'a', deviceId: 'd', path: '/folder' };
  await expect(accountWorkspace({ ...request, deviceId: 'other' })).rejects.toThrow('computer');
  expect(current.resolve).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<object>();
  current.resolve.mockReturnValueOnce(pending.promise);
  const reading = accountWorkspace(request);
  expect(current.resolve).toHaveBeenCalledExactlyOnceWith('/folder');
  current.home = { ...current.home };
  pending.resolve({ projectId: 'p', workspaceId: 'w' });
  await expect(reading).rejects.toThrow('account changed');
});

it('never routes a stale request to the current account and refuses late replies', async () => {
  const query = { kind: 'session', sessionId: 's', includeAgent: true };
  await expect(accountWorkspace({ ...query, accountId: 'b' })).rejects.toThrow('active account');
  expect(current.invoke).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<object>();
  current.invoke.mockReturnValueOnce(pending.promise);
  const reading = accountWorkspace({ ...query, accountId: 'a' });
  current.home = { accountId: 'b', deviceId: 'other' };
  pending.resolve({ sessionId: 's' });
  await expect(reading).rejects.toThrow('account changed');
});
