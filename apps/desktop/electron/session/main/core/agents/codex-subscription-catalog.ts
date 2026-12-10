import type { SessionpageLeg } from '@shared/core/sessions/sessions';
import { listSignedInCodexAccounts } from './harness-connections';
import { lookupHarnessModelCatalog, getHarnessModelCatalog } from './harness-model-catalog';
import type { HarnessCatalogLookup } from './harness-model-catalog-types';

async function currentSubscription() {
  const account = (await listSignedInCodexAccounts()).find(item => item.current);
  if (!account) return undefined;
  const { readPublishedAgentConfig } = await import('@main/core/agent-config/runtime-process/host');
  const live = await readPublishedAgentConfig('codex');
  return live?.connectionAuth?.[account.id]?.status.kind === 'unauthenticated' ? undefined : account;
}

export async function readCodexModelCatalog(
  options: { leg: SessionpageLeg; harnessVersion?: string | null; force?: boolean },
  wait: boolean,
): Promise<HarnessCatalogLookup> {
  const account = await currentSubscription();
  const scoped = account ? { ...options, connectionId: account.id } : options;
  const answer = wait
    ? { state: await getHarnessModelCatalog('codex', scoped), refreshing: false }
    : await lookupHarnessModelCatalog('codex', scoped);
  if (!account) return answer;
  // Rows, selected model and default effort describe one probe, under the same selected account.
  const { state } = answer;
  return { ...answer, state: { ...state, subscriptionGroups: [{
    connectionId: account.id, name: account.name || 'Codex', current: true, plan: account.plan,
    models: state.kind === 'ready' ? state.models : [],
  }] } };
}
