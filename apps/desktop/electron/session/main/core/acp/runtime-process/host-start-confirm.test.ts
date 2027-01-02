import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setEmdashIdentityProvisioner } from '../emdash-mcp-injector';
import { provisionStartIdentity } from './host';

const answered = (confirmStart?: () => Promise<void>) =>
  setEmdashIdentityProvisioner(async () => ({ guguAgentUserId: 'agent', chatId: '', confirmStart }));
const start = () => provisionStartIdentity({ sessionId: 's', providerId: 'codex', projectId: 'p', cwd: '/work' }, 'fresh', { agentDisplayName: 'Codex 1' });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); setEmdashIdentityProvisioner(null); });

it('does not hold a start for a server that never answers', async () => {
  answered(() => new Promise(() => {}));
  const started = vi.fn();
  void start().then(started);
  await vi.advanceTimersByTimeAsync(1_400);
  expect(started).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(started).toHaveBeenCalledWith(expect.objectContaining({ guguAgentUserId: 'agent' }));
});

it('refuses a start the server answers in time, and goes on at once when there is room', async () => {
  answered(async () => { throw Object.assign(new Error('no room'), { awaitsPerson: true }); });
  await expect(start()).rejects.toMatchObject({ message: 'no room', awaitsPerson: true });
  answered(async () => {});
  await expect(start()).resolves.toMatchObject({ guguAgentUserId: 'agent' });
  expect(vi.getTimerCount()).toBe(0);
});

it('leaves a refusal that comes too late for the next start', async () => {
  const late = Promise.withResolvers<void>();
  answered(() => late.promise);
  const started = start();
  await vi.advanceTimersByTimeAsync(1_600);
  await expect(started).resolves.toMatchObject({ guguAgentUserId: 'agent' });
  late.reject(new Error('no room'));
  await vi.advanceTimersByTimeAsync(0);
});
