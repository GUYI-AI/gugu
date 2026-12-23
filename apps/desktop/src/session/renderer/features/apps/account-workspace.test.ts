import { expect, it, vi } from 'vitest';
import { accountWorkspace } from './account-workspace';

const current = vi.hoisted(() => ({ home: { accountId: 'a' }, invoke: vi.fn() }));
vi.mock('@/lib/devices/accountProcessHome', () => ({ accountProcessHome: { home: () => current.home } }));
vi.mock('@/lib/sessionPublication', () => ({ getRendererSession: () => ({ user: { id: 'a' } }) }));
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: (machine: unknown) => {
  expect(machine).toBeNull();
  return { sessionTimeline: { accountAppWorkspace: current.invoke } };
} }));

it('never routes a stale request to the current account and refuses late replies', async () => {
  const query = { kind: 'session', sessionId: 's', includeAgent: true };
  await expect(accountWorkspace({ ...query, accountId: 'b' })).rejects.toThrow('active account');
  expect(current.invoke).not.toHaveBeenCalled();
  const pending = Promise.withResolvers<object>();
  current.invoke.mockReturnValueOnce(pending.promise);
  const reading = accountWorkspace({ ...query, accountId: 'a' });
  current.home = { accountId: 'b' };
  pending.resolve({ sessionId: 's' });
  await expect(reading).rejects.toThrow('account changed');
});
