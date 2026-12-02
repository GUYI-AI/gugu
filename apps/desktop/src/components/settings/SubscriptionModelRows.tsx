import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { Trash2 } from '@/lib/icons';
import { SettingsNote, SettingsRow } from './SettingsPrimitives';
import { Unknown } from '@/components/ui/Unknown';
import { Button } from '@renderer/lib/ui/button';
import { AppIcon } from '@renderer/lib/components/app-icon';
import type { ReactNode } from 'react';
import { CodingPlanGroup } from './CodingPlanGroup';
import { subscriptionPlans } from '@gugu/session-core/models/provider-presets';
import { InlineConnectionName } from './InlineConnectionName';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useConnectionDetails } from '@renderer/features/settings/subscriptions/listed-connections';
import { useAgentAuthStatus } from '@renderer/lib/stores/use-agent-auth-status';
import { errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { refreshFailure } from '@/lib/replica';
import { SubscriptionModelQuota } from './SubscriptionModelQuota';

export function SubscriptionModelRows({ agent, connections, onRetry, error, notice, ...rowProps }: {
  agent: AgentPayload; machine: string | null; connections: HarnessConnection[] | undefined; busy: boolean;
  onSignIn: (id: string) => void; onRemove: (id: string) => void; onSelect: (id: string) => void; onRename: (id: string, name: string) => Promise<void>; onRetry: () => void; error?: string | null; notice?: ReactNode;
}) {
  const { translate } = useSessionMessages();
  if (connections?.length === 0 && !error) return null;
  return <CodingPlanGroup id={agent.id === 'codex' ? 'chatgpt-subscription' : `${agent.id}-subscription`} name={subscriptionPlans[agent.id]?.vendor ?? agent.name} icon={<AppIcon id={agent.id} size={20} />}>
    {notice}
    {error && <SettingsRow description={<SettingsNote tone="danger" role="alert">{error}</SettingsNote>} control={<Button size="sm" variant="outline" onClick={onRetry}>{translate('common.retry')}</Button>} />}
    {!error && !connections && <SettingsRow control={<Unknown className="h-4 w-32" />} />}
    {connections?.map(connection => <SubscriptionModelRow key={connection.id} {...rowProps} agent={agent}
      connection={connection} multiple={connections.length > 1} />)}
  </CodingPlanGroup>;
}

function SubscriptionModelRow({ agent, machine, connection, busy, onSignIn, onRemove, onSelect, onRename, multiple }: Omit<Parameters<typeof SubscriptionModelRows>[0], 'connections' | 'error' | 'onRetry' | 'notice'> & { connection: HarnessConnection; multiple: boolean }) {
  const { translate } = useSessionMessages();
  const reading = useConnectionDetails(machine, agent.id, connection.id);
  const details = reading.state === 'value' ? reading.value : undefined;
  const { auth } = useAgentAuthStatus(agent.id, undefined, { machine, probe: false });
  const status = connection.current && auth?.status.kind === 'unauthenticated' && auth.status.reason === 'expired' ? auth.status : details?.status;
  const account = status?.kind === 'authenticated' ? status.account : undefined;
  const { plan, payer } = details?.plan ?? {};
  const native = connection.kind === 'native';
  const provider = agent.id === 'antigravity' ? 'antigravity' : agent.id === 'claude' ? 'claude' : 'codex';
  const expired = status?.kind === 'unauthenticated' && status.reason === 'expired';
  const statusLabel = status?.kind === 'unauthenticated' ? (expired ? 'expired' : 'signedOut')
    : native && status?.kind === 'authenticated' ? 'signedIn' : undefined;
  const state = statusLabel && <span className={expired ? 'gg-model-expired' : 'text-xs text-foreground-muted'}>
    {translate(`subscriptions.connections.${statusLabel}`)}</span>;
  const signIn = !(status?.kind === 'authenticated' && status.credentialKind === 'api-key') &&
    <Button size="sm" variant="outline" disabled={busy} data-testid={`model-sign-in-${connection.id}`} onClick={() => onSignIn(connection.id)}>
      {translate('subscriptions.connections.signInAgain')}</Button>;
  return <SubscriptionModelQuota machine={machine} provider={provider} connectionId={connection.id}
    account={account} plan={plan} enabled={status?.kind === 'authenticated' && payer !== 'api-key' && payer !== 'custom-endpoint'}>
    {(quota, brand) => <SettingsRow data-subscription-model={`${agent.id}:${connection.id}`}
      title={<InlineConnectionName name={connection.name || defaultName(brand)} busy={busy} onRename={name => onRename(connection.id, name)} />}
      description={refreshFailure(reading)
        ? <span role="alert" className="subscription-error block">{translate('customModels.statusReadFailed')}</span>
        : quota ? state : undefined}
      control={<div className="gg-model-subscription-controls">
        <div className="gg-model-subscription-usage">
          {quota || <div className="gg-model-subscription-usage-state">{state}{signIn}</div>}
        </div>
        <div className="gg-model-subscription-actions">
          {quota && signIn}
          <div className="gg-model-subscription-state">
            <div className="gg-model-subscription-status">
              {(multiple || native || provider === 'antigravity') && (connection.current
                ? <span className="text-xs text-foreground-muted" data-testid={`model-current-${connection.id}`}>{translate('subscriptions.connections.current')}</span>
                : <Button size="sm" variant="outline" disabled={busy} data-testid={`model-switch-${connection.id}`} onClick={() => onSelect(connection.id)}>{translate('subscriptions.connections.switchAction')}</Button>)}
            </div>
            <div className="gg-model-subscription-remove">
              {!native && <Button className="gg-model-icon-button" size="icon" variant="ghost" disabled={busy} aria-label={translate('customModels.remove')} data-testid={`model-remove-${connection.id}`} onClick={() => onRemove(connection.id)}><Trash2 className="size-4" /></Button>}
            </div>
          </div>
        </div>
      </div>} />}</SubscriptionModelQuota>;
  function defaultName(brand: string) {
    if (provider === 'antigravity') return account || plan || agent.name;
    if (native) return translate('subscriptions.connections.existing');
    if (plan) return plan.toLowerCase().includes(brand.toLowerCase()) ? plan : `${brand} ${plan}`;
    return translate(provider === 'claude' ? 'customModels.claudeAccount' : 'customModels.codexAccount');
  }
}

export function SubscriptionAccountField({ agent, machine, connectionId, creating, failure, onLogin, onSave, onCancel }: {
  agent: AgentPayload; machine: string | null; connectionId?: string; creating: boolean; failure: string | null;
  onLogin: () => void; onSave: () => void; onCancel: () => void;
}) {
  const { translate } = useSessionMessages();
  const details = useConnectionDetails(machine, agent.id, connectionId);
  const pending = Boolean(connectionId) && details.state === 'unknown';
  const failed = connectionId && refreshFailure(details);
  const account = details.state === 'value' && details.value.status.kind === 'authenticated' ? details.value.status : undefined;
  return <div className="subscription-connection-form">
    <label>{translate('customModels.account')}<span className="flex items-center gap-2">
      <input className="h-9 min-w-0 flex-1 rounded-md border bg-muted px-3 text-sm" readOnly aria-label={translate('customModels.account')}
        value={account ? account.account || translate('subscriptions.connections.account') : translate('customModels.notSignedIn')} />
      <Button type="button" variant="outline" size="sm" disabled={creating || pending} onClick={onLogin}>{translate('subscriptions.connections.signIn')}</Button>
    </span></label>
    {failure && <SettingsNote tone="danger" role="alert">{failure}</SettingsNote>}
    {failed && <SettingsNote tone="danger" role="alert">{errorText(failed)}</SettingsNote>}
    {pending && <Unknown className="h-3 w-32" />}
    <div className="flex justify-end gap-2 pt-2">
      <Button type="button" variant="outline" disabled={creating} onClick={onCancel}>{translate('common.cancel')}</Button>
      <Button type="button" data-testid="subscription-model-save" disabled={!account || creating} onClick={onSave}>{translate('common.save')}</Button>
    </div>
  </div>;
}
