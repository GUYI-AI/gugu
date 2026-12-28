// Each account has its own connections and models: right after switching accounts Settings shows this account's, never
// the ones read for the account before (subscription-queries.ts, custom-models.ts).
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ person: 'ann' }));
vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: async () => ({
  listConnections: async () => ({ success: true, data: [{ id: host.person }] }),
  listCustomModels: async () => ({ success: true, data: [{ id: host.person }] }),
  readSubscription: async () => ({ success: true, data: { payer: 'subscription', plan: host.person } }),
  readSubscriptionUsage: async () => ({ success: true, data: { kind: 'windows', windows: [], readAt: 1, account: host.person } }),
  refreshAuthStatus: async () => ({ success: true, data: { account: host.person } }),
}) }));

const { followRendererSession } = await import('@/lib/replica');
const { connectionAvailability, connectionDetails, harnessConnections, subscriptionPlan, subscriptionUsage } = await import('./subscription-queries');
const { customModels } = await import('@renderer/features/sessions/session-config/custom-models');

beforeEach(() => {
  followRendererSession('SIGNED_OUT', null);
  host.person = 'ann';
});

const readings = (provider: string) => ({
  connections: { shown: () => harnessConnections.peekValue(null, provider), read: () => harnessConnections.fetch(null, provider) },
  details: { shown: () => connectionDetails.peekValue(null, provider, 'work'), read: () => connectionDetails.fetch(null, provider, 'work') },
  signIn: { shown: () => connectionAvailability.peekValue(null, provider, 'work'), read: () => connectionAvailability.fetch(null, provider, 'work') },
  plan: { shown: () => subscriptionPlan.peekValue(null, provider), read: () => subscriptionPlan.fetch(null, provider) },
  usage: { shown: () => subscriptionUsage.peekValue(null, provider, null), read: () => subscriptionUsage.fetch(null, provider, null) },
  models: { shown: () => customModels.peekValue(null), read: () => customModels.fetch(null) },
});

it.each(['claude', 'codex'])('shows the account its own %s connections and models right after switching', async (provider) => {
  followRendererSession('SIGNED_IN', 'account-a');
  for (const reading of Object.values(readings(provider))) await reading.read();
  host.person = 'bob';
  followRendererSession('SIGNED_IN', 'account-b');
  for (const [name, reading] of Object.entries(readings(provider))) {
    expect(reading.shown(), name).toBeUndefined();
    expect(JSON.stringify(await reading.read()), name).toContain('bob');
  }
});
