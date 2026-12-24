import { expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ currentPlan: undefined as { plan: string } | undefined, shown: 'ChatGPT Plus' }));

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({
  readSubscriptionUsage: async () => ({ success: true, data: { kind: 'windows', windows: [], readAt: 1, currentPlan: host.currentPlan } }),
}) }));
vi.mock('@/lib/replica', () => ({
  UNKNOWN: { state: 'unknown' },
  useReplica: () => ({ state: 'unknown' }),
  replica: (model: object) => ({ ...model, peekValue: () => ({ plan: { payer: 'subscription', plan: host.shown } }), refresh: vi.fn() }),
}));

const { connectionDetails, subscriptionUsage } = await import('./subscription-queries');
const read = () => (subscriptionUsage as unknown as { read: (...key: unknown[]) => Promise<unknown> }).read('device', null, 'codex', 'account');

it('reads the row again only when a usage answer names another plan than the row shows', async () => {
  await read();
  host.currentPlan = { plan: 'ChatGPT Plus' };
  await read();
  expect(connectionDetails.refresh).not.toHaveBeenCalled();

  host.currentPlan = { plan: 'ChatGPT Free' };
  await read();
  expect(connectionDetails.refresh).toHaveBeenCalledWith(null, 'codex', 'account');
});
