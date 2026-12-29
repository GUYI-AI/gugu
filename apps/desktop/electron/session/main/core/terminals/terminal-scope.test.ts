import { expect, it, vi } from 'vitest';
import { resolveTerminalScope } from './terminal-scope';

const mocks = vi.hoisted(() => ({ resolveSession: vi.fn(), ensureSessionMounted: vi.fn() }));
vi.mock('../projects/utils', () => ({ resolveSession: mocks.resolveSession }));
vi.mock('../sessions/session-service', () => ({ sessionService: { ensureSessionMounted: mocks.ensureSessionMounted } }));
vi.mock('../sessions/session-family', () => ({ otherMachines: vi.fn() }));
vi.mock('./impl/local-terminal-provider', () => ({ LocalTerminalProvider: class {} }));

it('mounts a session this process has not mounted before giving its terminals', async () => {
  const terminals = {};
  let mounted = false;
  mocks.resolveSession.mockImplementation(() => (mounted ? { terminals } : undefined));
  mocks.ensureSessionMounted.mockImplementation(async () => { mounted = true; });

  await expect(resolveTerminalScope('session-1')).resolves.toEqual({ provider: terminals });
  expect(mocks.ensureSessionMounted).toHaveBeenCalledWith('session-1');
});
