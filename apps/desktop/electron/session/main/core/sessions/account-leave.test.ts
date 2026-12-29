import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  live: [] as Array<{ projectId: string; sessionId: string; busy: boolean; acp: boolean }>,
  interruptible: [] as string[],
  calls: [] as string[],
}));
vi.mock('drizzle-orm', () => ({ eq: (_column: unknown, value: string) => value }));
vi.mock('@main/db/schema', () => ({ sessions: { id: 'id' } }));
vi.mock('@main/db/client', () => ({ db: { select: () => ({ from: () => ({ where: (id: string) => ({ get: () => ({ id }) }) }) }) } }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: (_channel: unknown, data: { sessionId: string }) => mocks.calls.push(`reclaimed:${data.sessionId}`) } }));
vi.mock('./host-activity', () => ({ interruptibleSessions: () => new Set(mocks.interruptible) }));
vi.mock('./session-name', () => ({ knownSessionName: (row: { id: string }) => row.id === 'named' ? 'Deploy' : null }));
vi.mock('./subscription-migration', () => ({
  liveSessions: async (provider: string) => provider === 'claude' ? mocks.live : [],
  stopForSwitch: vi.fn(async ({ sessionId }: { sessionId: string }) => { mocks.calls.push(`stop:${sessionId}`); }),
}));

const { sessionsLeavingInterrupts, stopTerminalsBeforeLeaving } = await import('./account-leave');
const { stopForSwitch } = await import('./subscription-migration');
const live = (sessionId: string, busy = false, acp = false) => mocks.live.push({ projectId: 'project', sessionId, busy, acp });

beforeEach(() => {
  mocks.live.length = 0;
  mocks.interruptible = [];
  mocks.calls.length = 0;
});

it('counts each working session once, a working Claude terminal too and an idle one not', async () => {
  mocks.interruptible = ['codex', 'chat'];
  live('chat', true, true);
  live('terminal', true);
  live('idle');
  await expect(sessionsLeavingInterrupts()).resolves.toEqual(['codex', 'chat', 'terminal']);
});

it('stops the Claude terminals and leaves the sessions that end with the process to it', async () => {
  live('chat', true, true);
  live('terminal', true);
  live('idle');
  await expect(stopTerminalsBeforeLeaving()).resolves.toBeNull();
  expect(mocks.calls).toEqual(['stop:terminal', 'reclaimed:terminal', 'stop:idle', 'reclaimed:idle']);
});

it('names the first terminal that would not stop, by its id when it has no name, and stops the others', async () => {
  live('named');
  live('after');
  vi.mocked(stopForSwitch).mockRejectedValueOnce(new Error('still there'));
  await expect(stopTerminalsBeforeLeaving()).resolves.toBe('Deploy');
  expect(mocks.calls).toEqual(['stop:after', 'reclaimed:after']);
  mocks.live.shift();
  vi.mocked(stopForSwitch).mockRejectedValueOnce(new Error('still there'));
  await expect(stopTerminalsBeforeLeaving()).resolves.toBe('after');
});
