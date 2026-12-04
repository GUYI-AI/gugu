import { numberSharedLabels } from '@gugu/session-core/models/custom-model';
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
  const accounts = signedIn.filter(account => live?.connectionAuth?.[account.id]?.status.kind !== 'unauthenticated');
  const labels = numberSharedLabels(accounts, account => account.name || 'Codex');
  const results = await Promise.all(accounts.map(async (account) => {
    const scoped = { ...options, connectionId: account.id };
    const { state, refreshing } = wait
      ? { state: await getHarnessModelCatalog('codex', scoped), refreshing: false }
      : await lookupHarnessModelCatalog('codex', scoped);
    return { group: { connectionId: account.id, name: labels.get(account)!, current: account.current, plan: account.plan,
      models: state.kind === 'ready' ? state.models : [] }, refreshing };
  }));
  return { groups: results.map(result => result.group), refreshing: results.some(result => result.refreshing) };
}
