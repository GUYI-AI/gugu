import { connectionProbeMessageKey } from '@renderer/features/settings/subscriptions/connection-probe-messages';
import { platform } from '@/platform';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator';
import { Unknown } from '@/components/ui/Unknown';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme';
import { useTheme } from '@/store/theme';
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host';
import { useMemo, useState, type ReactNode } from 'react';
import { observer } from 'mobx-react-lite';
import { Pencil, Trash2, Link, RefreshCw, Globe, Plus, Settings2 } from '@/lib/icons';
import { useReplica, valueOf } from '@/lib/replica';
import { Button } from '@renderer/lib/ui/button';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useAgents } from '@renderer/lib/stores/use-agents';
import { refreshModelSubscriptions, subscriptionPlan, useSubscriptionPlan, errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { customModels } from '@renderer/features/sessions/session-config/custom-models';
import { customModelApiUrl, numberSharedLabels, type CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { providerPresets } from '@gugu/session-core/models/provider-presets';
import { vendorName } from '@/i18n/vendorName';
import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';
import { useSelectedRemoteDevice } from '@renderer/features/remote-hosts/device-scope-picker';
import { settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store';
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives';
import { modelImportSource, modelImportOrigin } from './model-import-source';
import { CustomModelDialog } from './CustomModelDialog';
import { CodingPlanGroup } from './CodingPlanGroup';
import { planLabel } from '@renderer/features/settings/subscriptions/subscription-view';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SubscriptionConnections } from '@renderer/features/settings/subscriptions/SubscriptionConnections';

const MODEL_GROUPS = [
  { id: 'coding-plan', testId: 'settings-coding-plans', addId: 'coding-plan-add', title: 'customModels.coding', add: 'customModels.addPlan' },
  { id: 'custom', testId: 'settings-custom-models', addId: 'custom-model-add', title: 'customModels.title', add: 'customModels.add' },
] as const;
type ModelGroup = (typeof MODEL_GROUPS)[number]['id'];
type NewModel = { group: 'coding-plan' | 'api'; account?: 'claude' | 'codex' | 'antigravity' };
const groupOf = (connection: CustomModelConnection): ModelGroup => !connection.pendingImport && providerPresets.some(preset => preset.id === connection.preset && preset.group === 'coding-plan') ? 'coding-plan' : 'custom';

type AddRequest = { addRequested?: boolean; onAddClose?: () => void; providedModels?: ReactNode };

export function CustomModelsGroup(props: AddRequest) {
  const { translate } = useSessionMessages();
  if (!platform.capabilities.modelSettings) return <>{props.providedModels}<SettingsNote data-testid="settings-models-desktop-only">{translate('customModels.desktopOnly')}</SettingsNote></>;
  return <AvailableCustomModelsGroup {...props} />;
}

function withLatestCatalog(connection: CustomModelConnection, connections: CustomModelConnection[]): CustomModelConnection {
  const catalogModels = connections.find(row => row.id === connection.id)?.catalogModels ?? connection.catalogModels;
  return { ...connection, catalogModels };
}

const AvailableCustomModelsGroup = observer(function AvailableCustomModelsGroup({ addRequested, onAddClose, providedModels }: AddRequest) {
  const { theme } = useTheme();
  const selected = useSelectedRemoteDevice(settingsDeviceStore);
  const machine = selected?.deviceId ?? null;
  const host = useMemo(() => machineLibraryHost(selected ? { deviceId: selected.deviceId, deviceLabel: selected.device.label, online: selected.device.isOnline, lastSeenAt: selected.device.lastSeenAt, hostKind: selected.device.hostKind } : null), [selected]);
  return <SessionUiTheme theme={theme} skin>
    <LibraryHostProvider value={host} key={host.key}><CustomModels machine={machine} addRequested={addRequested} onAddClose={onAddClose} providedModels={providedModels} /></LibraryHostProvider>
  </SessionUiTheme>;
});

const CustomModels = observer(function CustomModels({ machine, addRequested, onAddClose, providedModels }: { machine: string | null } & AddRequest) {
  const { translate } = useSessionMessages();
  const reading = useReplica(customModels, [machine]);
  const connections = valueOf(reading) ?? [];
  const connectionNames = numberSharedLabels(connections, connectionName);
  const agents = valueOf(useAgents());
  const accountAgents = agents?.filter(agent => agent.id === 'claude' || agent.id === 'codex' || agent.id === 'antigravity') ?? [];
  const planAgents = agents?.filter(agent => agent.id !== 'claude' && agent.id !== 'codex' && agent.id !== 'antigravity' &&
    agent.capabilities.subscription && agent.reading === 'installed') ?? [];
  const [userEdit, setEditing] = useState<CustomModelConnection | NewModel | null>(null);
  const [editingModel, setEditingModel] = useState<string | undefined>(undefined);
  const editModel = (connection: CustomModelConnection, modelId?: string) => {
    setEditingModel(modelId);
    setEditing(connection);
    void customModels.refresh(machine);
  };
  const editing: CustomModelConnection | NewModel | null = addRequested ? { group: 'api' } : userEdit;
  const [refreshing, setRefreshing] = useState(false);
  const refreshPlans = async () => {
    if (refreshing) return;
    setRefreshing(true); setFeedback(null);
    try {
      await Promise.all([refreshModelSubscriptions(machine, accountAgents.map(agent => agent.id)),
        ...planAgents.map(agent => subscriptionPlan.refresh(machine, agent.id))]);
    }
    catch (error) { setFeedback({ group: 'coding-plan', text: errorText(error) }); }
    finally { setRefreshing(false); }
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ group: ModelGroup; text: string } | null>(null);
  const refresh = () => { void customModels.refresh(machine); };
  const testConnection = async (connection: CustomModelConnection) => {
    setBusy(connection.id); setFeedback(null);
    try {
      const client = await getAgentConfigRuntimeClient(machine);
      const result = await client.testCustomModel({ connectionId: connection.id, modelId: connection.models[0]?.id });
      if (!result.success) throw new Error(errorText(result.error));
      const text = result.data.kind === 'listed' ? translate('customModels.connected', { count: result.data.models.length })
        : result.data.kind === 'connected' ? translate('customModels.connectedNoList')
        : translate(connectionProbeMessageKey(result.data.reason, providerPresets.some(preset => preset.id === connection.preset)));
      setFeedback({ group: groupOf(connection), text });
    } catch (error) { setFeedback({ group: groupOf(connection), text: errorText(error) }); }
    finally { setBusy(null); }
  };
  const removeConnection = async (connection: CustomModelConnection) => {
    const connectionId = connection.id;
    const report = (text: string) => setFeedback({ group: groupOf(connection), text });
    setBusy(connectionId); setFeedback(null);
    try {
      const client = await getAgentConfigRuntimeClient(machine);
      const result = await client.removeCustomModel({ connectionId });
      if (!result.success) throw new Error(errorText(result.error));
      await customModels.refresh(machine);
    } catch (error) { report(errorText(error)); }
    finally { setBusy(null); }
  };
  return <>
    {MODEL_GROUPS.map(({ id: group, testId, addId, title, add }) => {
      const renderPlan = (connection: CustomModelConnection) => <SettingsRow
        key={connection.id} data-custom-connection={connection.id} title={connection.name}
        description={!connection.confirmedAt ? translate(connection.discovered ? 'customModels.reviewSource' : 'customModels.needsReview', modelImportOrigin(connection)) : connection.keyUnreadable ? translate('customModels.keyUnreadable') : !connection.keySaved ? translate('customModels.keyMissing') : undefined}
        control={<div className="flex items-center gap-1">
          {!connection.confirmedAt && <Button variant="secondary" size="sm" onClick={() => editModel(connection)}>{translate('customModels.review')}</Button>}
          <Button className="gg-model-icon-button" size="icon" variant="ghost" aria-label={translate('customModels.edit')} onClick={() => editModel(connection)}><Pencil className="size-4" /></Button>
          <Button className="gg-model-icon-button" size="icon" variant="ghost" aria-label={translate('customModels.remove')} disabled={busy === connection.id} onClick={() => void removeConnection(connection)}><Trash2 className="size-4" /></Button>
        </div>}
      />;
      return <SettingsGroup key={group} data-testid={testId} title={<span className="gg-model-card-heading">
      <span>{translate(title)}{group === 'coding-plan' && <span className="gg-plan-group-description">{translate('customModels.subscriptionDescription')}</span>}</span>
      <span className="flex items-center gap-2">
        {group === 'coding-plan' && <Button size="icon" variant="ghost" className="gg-model-icon-button" aria-label={translate('subscriptions.refresh')} title={translate('subscriptions.refresh')}
          data-testid="coding-plan-refresh" disabled={refreshing} onClick={() => void refreshPlans()}>{refreshing ? <LoadingIndicator size="inline" /> : <RefreshCw className="size-4" />}</Button>}
        <Button size={group === 'coding-plan' ? 'sm' : 'icon'} variant={group === 'coding-plan' ? 'outline' : 'ghost'}
          className={group === 'coding-plan' ? undefined : 'gg-model-icon-button'} aria-label={translate(add)} title={translate(add)}
          onClick={() => setEditing({ group: group === 'coding-plan' ? group : 'api' })} data-testid={addId}>
          {group === 'coding-plan' ? translate(add) : <Plus aria-hidden="true" className="size-4" />}
        </Button>
      </span>
    </span>} footer={feedback?.group === group ? <SettingsNote role="status">{feedback.text}</SettingsNote> : undefined}>
      {group === 'coding-plan' && accountAgents.sort((a, b) => Number(a.id === 'claude') - Number(b.id === 'claude')).map(agent => (
        <SubscriptionConnections key={agent.id} agent={agent} machine={machine} modelRows />
      ))}
      {group === 'coding-plan' && planAgents.map(agent => <DetectedCodingPlan key={agent.id} agent={agent} machine={machine} />)}
      {group === 'custom' && providedModels}
      {reading.state === 'error' ? (group === 'custom' ? <SettingsRow description={errorText(reading.error)} control={<Button onClick={refresh}>{translate('common.retry')}</Button>} /> : null)
        : reading.state === 'unknown' ? <SettingsRow control={<Unknown className="w-32" />} /> : <>
          {group === 'custom' && <RefreshFailed reading={reading} />}
          {group === 'coding-plan' ? providerPresets.filter(preset => preset.group === group).map(preset => {
            const connections = reading.value.filter(connection => !connection.pendingImport && connection.preset === preset.id);
            if (!connections.length) return null;
            const icon = modelProviderIcon({ id: preset.id, name: preset.name, iconKey: preset.icon });
            return <CodingPlanGroup key={preset.id} id={preset.id} name={vendorName(preset.name)} icon={icon}>
              {connections.map(renderPlan)}
            </CodingPlanGroup>;
          }) : reading.value.filter(connection => groupOf(connection) === group).sort((a, b) => Number(Boolean(a.pendingImport)) - Number(Boolean(b.pendingImport))).map(connection => {
            if (connection.pendingImport) return <SettingsRow key={connection.id} data-custom-connection={connection.id} title={connection.name}
              leading={connectionIcon(connection)}
              description={translate('customModels.pendingImport', { source: modelImportSource(connection) === 'claude' ? 'Claude Code' : 'Codex' })}
              control={<div className="flex items-center gap-1"><Button variant="secondary" size="sm" onClick={() => editModel(connection)}>{translate('customModels.confirm')}</Button>
                <Button className="gg-model-icon-button" size="icon" variant="ghost" aria-label={translate('customModels.ignore')} disabled={busy === connection.id} onClick={() => void removeConnection(connection)}><Trash2 className="size-4" /></Button></div>} />;
            const actions = {
              busy: busy === connection.id,
              // A connection with a saved key opens as a whole; one without opens its first model to take the key.
              onEdit: () => editModel(connection, connection.keySaved || connection.pendingImport ? undefined : connection.models[0]?.id ?? ""),
              onTest: () => void testConnection(connection),
              onRemove: () => void removeConnection(connection),
            };
            return <ModelConnectionGroup key={connection.id} connection={connection} name={connectionNames.get(connection)!} showAddress={reading.value.some(other => other.id !== connection.id && endpointHost(other) === endpointHost(connection))} {...actions} />;
          })}
        </>}
    </SettingsGroup>;
    })}
    {editing && <CustomModelDialog
      key={'group' in editing ? editing.account ?? editing.group : editing.id}
      machine={machine}
      group={'group' in editing ? editing.group : (providerPresets.find(preset => preset.id === editing.preset)?.group ?? 'custom')}
      initialAccount={'group' in editing ? editing.account : undefined}
      connection={'group' in editing ? undefined : withLatestCatalog(editing, connections)}
      modelId={'group' in editing ? undefined : editingModel}
      manageCatalog={!('group' in editing) && groupOf(editing) !== 'coding-plan' && (editing.keySaved || editing.pendingImport) && editingModel === undefined}
      onClose={() => { setEditing(null); onAddClose?.(); }}
    />}
  </>;
});

const DetectedCodingPlan = observer(function DetectedCodingPlan({ agent, machine }: { agent: AgentPayload; machine: string | null }) {
  const { translate } = useSessionMessages();
  const plan = valueOf(useSubscriptionPlan(machine, agent.id));
  if (plan?.payer !== 'subscription') return null;
  return <CodingPlanGroup id={agent.id} name={agent.name} icon={<AppIcon id={agent.id} asset={agent.icon} size={20} />}>
    <SettingsRow title={planLabel(plan, translate) ?? translate('subscriptions.payer.subscription')} />
  </CodingPlanGroup>;
});

type ConnectionActions = {
  busy: boolean;
  onEdit: () => void;
  onTest: () => void;
  onRemove: () => void;
};

function connectionIcon(connection: CustomModelConnection) {
  const preset = providerPresets.find(({ id }) => id === connection.preset);
  return (preset ? modelProviderIcon({ id: preset.id, name: preset.name, iconKey: preset.icon }) : null) ?? <Globe aria-hidden="true" />;
}

function ModelConnectionGroup({ connection, name, showAddress, busy, onEdit, onTest, onRemove }: { connection: CustomModelConnection; name: string; showAddress: boolean } & ConnectionActions) {
  const { translate } = useSessionMessages();
  const count = connection.models.length + (connection.disabledModels?.length ?? 0);
  const manageLabel = translate(!connection.keySaved ? 'customModels.enterKeyHere' : count ? 'customModels.manageConnectionModels' : 'customModels.selectModel');
  const details = [
    !connection.confirmedAt ? translate(connection.discovered ? 'customModels.reviewSource' : 'customModels.needsReview', modelImportOrigin(connection)) : null,
    showAddress ? customModelApiUrl(connection) : null,
    count === 0 ? translate('customModels.noModel') : null,
    connection.keyUnreadable ? translate('customModels.keyUnreadable') : !connection.keySaved ? translate('customModels.keyMissing') : null,
  ].filter(Boolean).join(' · ');
  return <div data-custom-connection={connection.id}>
    <ModelProviderRow icon={connectionIcon(connection)} name={name} description={details || undefined}
      manageLabel={manageLabel} onManage={onEdit} endAction={<>{!connection.confirmedAt && <Button variant="secondary" size="sm" onClick={onEdit}>{translate('customModels.review')}</Button>}<Button className="gg-model-icon-button" size="icon" variant="ghost"
        aria-label={translate('customModels.test')} disabled={busy} onClick={onTest}><Link className="size-4" /></Button>
        <Button className="gg-model-icon-button" size="icon" variant="ghost"
        aria-label={translate('customModels.remove')} disabled={busy} onClick={onRemove}><Trash2 className="size-4" /></Button></>} />
  </div>;
}

export function ModelProviderRow({ icon, name, description, manageLabel, onManage, endAction, manageTestId }: {
  icon: ReactNode; name: ReactNode; description?: string; manageLabel: string; onManage: () => void; endAction?: ReactNode; manageTestId?: string;
}) {
  return <SettingsRow className="gg-model-connection-header" leading={icon} stack title={name} description={description}
    control={<div className="gg-model-connection-actions">
      <Button className="gg-model-icon-button" size="icon" variant="ghost" aria-label={manageLabel} title={manageLabel}
        data-testid={manageTestId} onClick={onManage}>
        <Settings2 aria-hidden="true" className="size-4" />
      </Button>
      {endAction ?? <span className="gg-model-icon-button" aria-hidden="true" />}
    </div>} />;
}

/** What a connection reads as in Settings: its provider when it has one, else the name or address it was saved with. */
function connectionName(connection: CustomModelConnection): string {
  const preset = providerPresets.find(({ id }) => id === connection.preset);
  return preset ? vendorName(preset.name) : connection.name || endpointHost(connection) || customModelApiUrl(connection);
}

function endpointHost(connection: CustomModelConnection): string | undefined {
  try { return new URL(customModelApiUrl(connection)).host; }
  catch { return undefined; }
}
