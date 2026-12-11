import type { SessionpageLeg } from '@shared/core/sessions/sessions';
import { listSignedInCodexAccounts } from './harness-connections';
import { lookupHarnessModelCatalog, getHarnessModelCatalog } from './harness-model-catalog';
import type { SubscriptionModelGroup } from './harness-model-catalog-types';

export async function readCodexSubscriptionCatalogs(
  options: { leg: SessionpageLeg; harnessVersion?: string | null; force?: boolean },
  wait: boolean,
): Promise<{ groups: SubscriptionModelGroup[]; refreshing: boolean }> {
  const signedIn = await listSignedInCodexAccounts();
  if (!signedIn.length) return { groups: [], refreshing: false };
  const { readPublishedAgentConfig } = await import('@main/core/agent-config/runtime-process/host');
  const live = await readPublishedAgentConfig('codex');
  // Only one subscription is in effect at a time: the menu offers the current account's models, tagged with its plan.
  const accounts = signedIn.filter(account => account.current && live?.connectionAuth?.[account.id]?.status.kind !== 'unauthenticated');
  const results = await Promise.all(accounts.map(async (account) => {
    if (account.signInStore) return { group: { connectionId: account.id, name: account.name || 'Codex', current: account.current,
      plan: account.plan, models: [], signInStore: account.signInStore }, refreshing: false };
    const scoped = { ...options, connectionId: account.id };
    const { state, refreshing } = wait
      ? { state: await getHarnessModelCatalog('codex', scoped), refreshing: false }
      : await lookupHarnessModelCatalog('codex', scoped);
    return { group: { connectionId: account.id, name: account.name || 'Codex', current: account.current, plan: account.plan,
      models: state.kind === 'ready' ? state.models : [] }, refreshing };
  }));
  return { groups: results.map(result => result.group), refreshing: results.some(result => result.refreshing) };
}
