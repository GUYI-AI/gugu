import type { AuthStatusModelState, HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SettingsNote, SettingsRow } from './SettingsPrimitives';
import { Unknown } from '@/components/ui/Unknown';
import { Button } from '@renderer/lib/ui/button';
import { useState, type ReactNode } from 'react';
import { RowMoreMenu } from './RowMoreMenu';
import { AccountMark } from './AccountMark';
import { signInAccount } from './sign-in-accounts';
import { InlineNameInput } from '../ui/InlineNameInput';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useConnectionDetails } from '@renderer/features/settings/subscriptions/listed-connections';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { refreshFailure } from '@/lib/replica';
import { SubscriptionModelQuota } from './SubscriptionModelQuota';
import { planLabel } from '@renderer/features/settings/subscriptions/subscription-view';
import { useMobileShell } from '@/hooks/useMobileShell'
import { ReadFailedLine } from '@/components/ui/ReadFailedLine'

/** One row per account: the maker's mark leads, the product sits in the description, the row's end holds the usage and
 * the one next step (sign in again, use this account); rename and remove are in •••. */
export function SubscriptionModelRows({ agent, connections, onRetry, error, notice, ...rowProps }: {
  agent: AgentPayload; machine: string | null; connections: HarnessConnection[] | undefined; busy: boolean;
  onSignIn: (id: string) => void; onRemove: (connection: HarnessConnection) => void; removable: (connection: HarnessConnection) => boolean; onSelect: (id: string) => void; onRename: (id: string, name: string) => Promise<void>; onRetry: () => void; error?: string | null; notice?: ReactNode;
}) {
  const { translate } = useSessionMessages();
  const onPhone = useMobileShell();
  if (connections?.length === 0 && !error) return null;
  return <>
    {notice}
    {error && <SettingsRow leading={<AccountMark agent={agent.id} />} title={signInAccount(agent.id).product}
      control={onPhone ? <Button size="sm" variant="outline" onClick={onRetry}>{translate('common.retry')}</Button> : undefined}
      description={<ReadFailedLine phone={<SettingsNote tone="danger" role="alert">{error}</SettingsNote>} message={error} onRetry={onRetry} />} />}
    {!error && !connections && <SettingsRow leading={<AccountMark agent={agent.id} />} title={signInAccount(agent.id).product} control={<Unknown className="h-4 w-32" />} />}
    {connections?.map(connection => <SubscriptionModelRow key={connection.id} {...rowProps} agent={agent}
      connection={connection} multiple={connections.length > 1} />)}
  </>;
}

/** An account's name; Rename in the row's ••• makes it editable where it stands. */
function ConnectionName({ name, renaming, onRename, onFailed, onEnd }: {
  name: string; renaming: boolean; onRename: (name: string) => Promise<void>; onFailed: (message: string) => void; onEnd: () => void;
}) {
  const { translate } = useSessionMessages();
  return renaming
    ? <InlineNameInput name={name} label={translate('session.rename')} maxLength={80} onCommit={onRename} onFailed={onFailed} onClose={onEnd} />
    : <span className="gg-model-name truncate" title={name}>{name}</span>;
}

/** The line under the name; a rename that failed says why there. */
function RowLine({ problem, children }: { problem: string; children: ReactNode }) {
  return problem ? <span role="alert" className="subscription-error block">{problem}</span> : children;
}

function SubscriptionModelRow({ agent, machine, connection, busy, onSignIn, onRemove, removable, onSelect, onRename, multiple }: Omit<Parameters<typeof SubscriptionModelRows>[0], 'connections' | 'error' | 'onRetry' | 'notice'> & { connection: HarnessConnection; multiple: boolean }) {
  const { translate } = useSessionMessages();
  const [renaming, setRenaming] = useState(false);
  const [renameFailed, setRenameFailed] = useState('');
  const reading = useConnectionDetails(machine, agent.id, connection.id);
  const details = reading.state === 'value' ? reading.value : undefined;
  const { auth } = useAgentAuthStatus(agent.id, { machine, probe: false });
  const status = expiredCurrentAccount(connection.current, auth?.status) ?? details?.status;
  const signedIn = status?.kind === 'authenticated' ? status : undefined;
  const plan = details?.plan;
  // A selected connection may be signed in while requests are billed outside its subscription.
  const paysOutsidePlan = plan?.payer === 'api-key' || plan?.payer === 'custom-endpoint';
  const native = connection.kind === 'native';
  const provider = agent.id === 'antigravity' || agent.id === 'claude' ? agent.id : 'codex';
  const signedOut = status?.kind === 'unauthenticated';
  const expired = signedOut && status.reason === 'expired';
  const choosable = multiple || native || provider === 'antigravity';
  const description = refreshFailure(reading)
    ? <span role="alert" className="subscription-error block">{translate('customModels.statusReadFailed')}</span>
    // An unnamed row is titled by its plan (defaultName): the line then says only the product, not the plan twice.
    : <ConnectionLine id={connection.id} product={signInAccount(agent.id).product} plan={connection.name || provider === 'antigravity' ? planLabel(plan ?? undefined, translate) ?? undefined : undefined} native={native}
      current={choosable && !!connection.current && !signedOut && !paysOutsidePlan} signedOut={signedOut} expired={expired} />;
  return <SubscriptionModelQuota machine={machine} provider={provider} connectionId={connection.id}
    account={signedIn?.account} plan={plan?.plan} enabled={!!signedIn && !paysOutsidePlan}>
    {(quota, brand) => { const name = connection.name || defaultName(brand); return <SettingsRow data-subscription-model={`${agent.id}:${connection.id}`} data-coding-provider={agent.id === 'codex' ? 'chatgpt-subscription' : `${agent.id}-subscription`} leading={<AccountMark agent={agent.id} />}
      title={<ConnectionName name={name} renaming={renaming} onRename={next => onRename(connection.id, next)}
        onFailed={setRenameFailed} onEnd={() => { setRenameFailed(''); setRenaming(false); }} />}
      description={<RowLine problem={renameFailed}>{description}</RowLine>}
      control={<div className="gg-model-row-actions">
        {quota}
        {signedOut
          ? <Button size="sm" variant="outline" disabled={busy} data-testid={`model-sign-in-${connection.id}`} onClick={() => onSignIn(connection.id)}>
            {/* The terminal's own login is signed in from the terminal; here a signed-out one leads to adding an account. */}
            {translate(native ? 'customModels.signInAccount' : 'subscriptions.connections.signInAgain')}</Button>
          : choosable && !connection.current && <Button size="sm" variant="outline" disabled={busy} data-testid={`model-switch-${connection.id}`} onClick={() => onSelect(connection.id)}>
            {translate('subscriptions.connections.switchAction')}</Button>}
        <RowMoreMenu testId={`model-more-${connection.id}`} actions={[
          { label: translate('session.rename'), onSelect: () => setRenaming(true), movesFocus: true, disabled: busy, testId: `model-rename-${connection.id}` },
          ...removable(connection) ? [{ label: translate('customModels.remove'), onSelect: () => onRemove(connection), danger: true, disabled: busy, testId: `model-remove-${connection.id}` }] : [],
        ]} />
      </div>} />; }}</SubscriptionModelQuota>;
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
