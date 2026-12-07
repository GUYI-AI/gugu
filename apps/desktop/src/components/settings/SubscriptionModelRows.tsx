import type { AuthStatusModelState, HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SettingsNote, SettingsRow } from './SettingsPrimitives';
import { Unknown } from '@/components/ui/Unknown';
import { Button } from '@renderer/lib/ui/button';
import { useState, type ReactNode } from 'react';
import { RowMoreMenu } from './RowMoreMenu';
import { AccountMark } from './AccountMark';
import { signInAccount } from './sign-in-accounts';
import { InlineConnectionName } from './InlineConnectionName';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useConnectionDetails } from '@renderer/features/settings/subscriptions/listed-connections';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { refreshFailure } from '@/lib/replica';
import { SubscriptionModelQuota } from './SubscriptionModelQuota';
import { planLabel } from '@renderer/features/settings/subscriptions/subscription-view';

/** One row per account: the maker's mark leads, the product sits in the description, the row's end holds the usage and
 * the one next step (sign in again, use this account); rename, remove and a native re-login are in •••. */
export function SubscriptionModelRows({ agent, connections, onRetry, error, notice, ...rowProps }: {
  agent: AgentPayload; machine: string | null; connections: HarnessConnection[] | undefined; busy: boolean;
  onSignIn: (id: string) => void; onRemove: (id: string) => void; onSelect: (id: string) => void; onRename: (id: string, name: string) => Promise<void>; onRetry: () => void; error?: string | null; notice?: ReactNode;
}) {
  const { translate } = useSessionMessages();
  if (connections?.length === 0 && !error) return null;
  return <>
    {notice}
    {error && <SettingsRow leading={<AccountMark agent={agent.id} />} title={signInAccount(agent.id).product}
      description={<SettingsNote tone="danger" role="alert">{error}</SettingsNote>} control={<Button size="sm" variant="outline" onClick={onRetry}>{translate('common.retry')}</Button>} />}
    {!error && !connections && <SettingsRow leading={<AccountMark agent={agent.id} />} title={signInAccount(agent.id).product} control={<Unknown className="h-4 w-32" />} />}
    {connections?.map(connection => <SubscriptionModelRow key={connection.id} {...rowProps} agent={agent}
      connection={connection} multiple={connections.length > 1} />)}
  </>;
}

function SubscriptionModelRow({ agent, machine, connection, busy, onSignIn, onRemove, onSelect, onRename, multiple }: Omit<Parameters<typeof SubscriptionModelRows>[0], 'connections' | 'error' | 'onRetry' | 'notice'> & { connection: HarnessConnection; multiple: boolean }) {
  const { translate } = useSessionMessages();
  const [renaming, setRenaming] = useState(false);
  const reading = useConnectionDetails(machine, agent.id, connection.id);
  const details = reading.state === 'value' ? reading.value : undefined;
  const { auth } = useAgentAuthStatus(agent.id, undefined, { machine, probe: false });
  const status = expiredCurrentAccount(connection.current, auth?.status) ?? details?.status;
  const signedIn = status?.kind === 'authenticated' ? status : undefined;
  const plan = details?.plan;
  const native = connection.kind === 'native';
  const provider = agent.id === 'antigravity' || agent.id === 'claude' ? agent.id : 'codex';
  const signedOut = status?.kind === 'unauthenticated';
  const expired = signedOut && status.reason === 'expired';
  // A signed-in terminal login can still be signed in again here (it logs into that same connection); not the row's next step.
  const reLogin = native && !!signedIn && signedIn.credentialKind !== 'api-key';
  const choosable = multiple || native || provider === 'antigravity';
  const description = refreshFailure(reading)
    ? <span role="alert" className="subscription-error block">{translate('customModels.statusReadFailed')}</span>
    // An unnamed row is titled by its plan (defaultName): the line then says only the product, not the plan twice.
    : <ConnectionLine id={connection.id} product={signInAccount(agent.id).product} plan={connection.name || provider === 'antigravity' ? planLabel(plan ?? undefined, translate) ?? undefined : undefined} native={native}
      current={choosable && !!connection.current && !signedOut} signedOut={signedOut} expired={expired} />;
  return <SubscriptionModelQuota machine={machine} provider={provider} connectionId={connection.id}
    account={signedIn?.account} plan={plan?.plan} enabled={!!signedIn && ['api-key', 'custom-endpoint'].every(payer => payer !== plan?.payer)}>
    {(quota, brand) => <SettingsRow data-subscription-model={`${agent.id}:${connection.id}`} data-coding-provider={agent.id === 'codex' ? 'chatgpt-subscription' : `${agent.id}-subscription`} leading={<AccountMark agent={agent.id} />}
      title={<InlineConnectionName name={connection.name || defaultName(brand)} busy={busy} editing={renaming} setEditing={setRenaming}
        onRename={name => onRename(connection.id, name)} />}
      description={description}
      control={<div className="gg-model-row-actions">
        {quota}
        {signedOut
          ? <Button size="sm" variant="outline" disabled={busy} data-testid={`model-sign-in-${connection.id}`} onClick={() => onSignIn(connection.id)}>
            {translate('subscriptions.connections.signInAgain')}</Button>
          : choosable && !connection.current && <Button size="sm" variant="outline" disabled={busy} data-testid={`model-switch-${connection.id}`} onClick={() => onSelect(connection.id)}>
            {translate('subscriptions.connections.switchAction')}</Button>}
        <RowMoreMenu testId={`model-more-${connection.id}`} actions={[
          { label: translate('session.rename'), onSelect: () => setRenaming(true), disabled: busy, testId: `model-rename-${connection.id}` },
          ...reLogin ? [{ label: translate('subscriptions.connections.signInAgain'), onSelect: () => onSignIn(connection.id), disabled: busy, testId: `model-sign-in-${connection.id}` }] : [],
          ...!native ? [{ label: translate('customModels.remove'), onSelect: () => onRemove(connection.id), danger: true, disabled: busy, testId: `model-remove-${connection.id}` }] : [],
        ]} />
      </div>} />}</SubscriptionModelQuota>;
  function defaultName(brand: string) {
    if (provider === 'antigravity') return signedIn?.account || plan?.plan || agent.name;
    if (plan?.plan) return plan.plan.toLowerCase().includes(brand.toLowerCase()) ? plan.plan : `${brand} ${plan.plan}`;
    if (native) return signedIn?.account || brand;
    return translate(provider === 'claude' ? 'customModels.claudeAccount' : 'customModels.codexAccount');
  }
}

/** The row's one line: the product (or its plan), where it came from, and whether it is in use or signed out. */
function ConnectionLine({ id, product, plan, native, current, signedOut, expired }: {
  id: string; product: string; plan: string | undefined; native: boolean; current: boolean; signedOut: boolean; expired: boolean;
}) {
  const { translate } = useSessionMessages();
  const name = !plan ? product : plan.toLowerCase().includes(product.toLowerCase()) ? plan : `${product} · ${plan}`;
  return <>{name}{native && ` · ${translate('subscriptions.connections.fromTerminal')}`}
    {current && <> · <span data-testid={`model-current-${id}`}>{translate('subscriptions.connections.current')}</span></>}
    {signedOut && <> · <span className={expired ? 'gg-model-expired' : undefined}>{translate(`subscriptions.connections.${expired ? 'expired' : 'signedOut'}`)}</span></>}</>;
}

function expiredCurrentAccount(current: boolean | undefined, status: AuthStatusModelState['status'] | undefined) {
  return current && status?.kind === 'unauthenticated' && status.reason === 'expired' ? status : undefined;
}
