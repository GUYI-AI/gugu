import { connectionProbeMessageKey, modelRefusedMessages } from '@renderer/features/settings/subscriptions/connection-probe-messages';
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
import { RefreshCw, Globe, Plus, ChevronRight } from '@/lib/icons';
import { useReplica, useReplicas, valueOf } from '@/lib/replica';
import { Button } from '@renderer/lib/ui/button';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useAgents, useOfferedAgents } from '@renderer/lib/stores/use-agents';
import { connectionDetails, refreshModelSubscriptions, subscriptionPlan, useSubscriptionPlan, errorText } from '@renderer/features/settings/subscriptions/subscription-queries';
import { customModels } from '@renderer/features/sessions/session-config/custom-models';
import { customModelApiUrl, numberSharedLabels, type CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { providerPresets } from '@gugu/session-core/models/provider-presets';
import { vendorName } from '@/i18n/vendorName';
import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon';
import { MACHINE_LIST_PENDING, useSelectedRemoteDevice } from '@renderer/features/remote-hosts/device-scope-picker';
import { settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store';
import { SettingsGroup, SettingsNote, SettingsRow } from './SettingsPrimitives';
import { modelImportSource, modelImportOrigin } from './model-import-source';
import { CustomModelDialog } from './CustomModelDialog';
import { RowMoreMenu } from './RowMoreMenu';
import { planLabel } from '@renderer/features/settings/subscriptions/subscription-view';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { SubscriptionConnections } from '@renderer/features/settings/subscriptions/SubscriptionConnections';
import { ReadFailed } from '@/components/ui/ReadFailed'

const MODEL_GROUPS = [
  { id: 'coding-plan', testId: 'settings-coding-plans', addId: 'coding-plan-add', title: 'customModels.coding', add: 'customModels.signInAccount' },
  { id: 'custom', testId: 'settings-custom-models', addId: 'custom-model-add', title: 'customModels.title', add: 'customModels.add' },
] as const;
type ModelGroup = (typeof MODEL_GROUPS)[number]['id'];
type NewModel = { group: 'coding-plan' | 'api' };
/** A Coding Plan is an API key on a preset address: it is listed with the person's own models, not with the account sign-ins. */
const isCodingPlan = (connection: CustomModelConnection) => !connection.pendingImport && providerPresets.some(preset => preset.id === connection.preset && preset.group === 'coding-plan');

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
  const picked = useSelectedRemoteDevice(settingsDeviceStore);
  const selected = picked === MACHINE_LIST_PENDING ? null : picked;
  const machine = selected?.deviceId ?? null;
  const host = useMemo(() => machineLibraryHost(selected ? { deviceId: selected.deviceId, deviceLabel: selected.device.label, online: selected.device.isOnline, lastSeenAt: selected.device.lastSeenAt, hostKind: selected.device.hostKind } : null), [selected]);
  // The chosen machine is not known yet (machine list not read): its models are not shown as this computer's.
  if (picked === MACHINE_LIST_PENDING) return null;
  return <SessionUiTheme theme={theme} skin>
    <LibraryHostProvider value={host} key={host.key}><CustomModels machine={machine} addRequested={addRequested} onAddClose={onAddClose} providedModels={providedModels} /></LibraryHostProvider>
  </SessionUiTheme>;
});

const CustomModels = observer(function CustomModels({ machine, addRequested, onAddClose, providedModels }: { machine: string | null } & AddRequest) {
  const { translate } = useSessionMessages();
  const reading = useReplica(customModels, [machine]);
  const connections = valueOf(reading) ?? [];
  const connectionNames = numberSharedLabels(connections, connectionName);
  const { reading: agentsReading, agents, accountAgents } = useAccountAgents();
  const planAgents = agents?.filter(agent => agent.id !== 'claude' && agent.id !== 'codex' && agent.id !== 'antigravity' &&
    agent.capabilities.subscription && agent.reading === 'installed') ?? [];
  // Sign-in probes run one at a time (the agent-config runtime). The plan rows below draw nothing until an agent turns out to
  // be on a subscription, so their probes wait until the account rows, which show a placeholder meanwhile, have their reading.
  const accountReadings = useReplicas(connectionDetails, accountAgents.map(agent => [machine, agent.id, 'native'] as [string | null, string, string]));
  const accountsRead = accountReadings.every(reading => reading.state !== 'unknown');
  // A subscription already signed in through the CLI is listed: the button then adds another account.
  const nativeSignedIn = accountReadings.some(reading => reading.state === 'value' && reading.value.status.kind === 'authenticated'
    && reading.value.status.credentialKind === 'subscription');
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
      const modelId = connection.models[0]?.id;
      const result = await client.testCustomModel({ connectionId: connection.id, modelId });
      if (!result.success) throw new Error(errorText(result.error));
      const text = result.data.kind === 'listed' ? translate('customModels.connected', { count: result.data.models.length })
        : result.data.kind === 'connected' ? translate('customModels.connectedNoList')
        : result.data.kind === 'model-refused' ? translate(modelRefusedMessages[result.data.reason], { model: modelId ?? '' })
        : translate(connectionProbeMessageKey(result.data.reason, providerPresets.some(preset => preset.id === connection.preset)));
      setFeedback({ group: 'custom', text });
    } catch (error) { setFeedback({ group: 'custom', text: errorText(error) }); }
    finally { setBusy(null); }
  };
  const removeConnection = async (connection: CustomModelConnection) => {
    const connectionId = connection.id;
    const report = (text: string) => setFeedback({ group: 'custom', text });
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
      const renderPlan = (connection: CustomModelConnection, vendor: string) => <SettingsRow
        key={connection.id} data-custom-connection={connection.id} leading={connectionIcon(connection)} title={connection.name}
        aria-label={translate('customModels.edit')} onClick={() => editModel(connection)}
        description={[vendor, !connection.confirmedAt ? translate(connection.discovered ? 'customModels.reviewSource' : 'customModels.needsReview', modelImportOrigin(connection)) : connection.keyUnreadable ? translate('customModels.keyUnreadable') : !connection.keySaved ? translate('customModels.keyMissing') : null].filter(Boolean).join(' · ')}
        control={<RowEnd>
          {!connection.confirmedAt && <Button variant="secondary" size="sm" onClick={() => editModel(connection)}>{translate('customModels.review')}</Button>}
          <RowMoreMenu actions={[{ label: translate('customModels.remove'), danger: true, disabled: busy === connection.id, onSelect: () => void removeConnection(connection) }]} />
        </RowEnd>}
      />;
      return <SettingsGroup key={group} data-testid={testId} title={translate(title)}
        note={group === 'coding-plan' ? translate('customModels.subscriptionDescription') : undefined} actions={<span className="flex items-center gap-2">
        {group === 'coding-plan' && <Button size="icon" variant="ghost" className="gg-model-icon-button" aria-label={translate('subscriptions.refresh')} title={translate('subscriptions.refresh')}
          data-testid="coding-plan-refresh" disabled={refreshing} onClick={() => void refreshPlans()}>{refreshing ? <LoadingIndicator size="inline" /> : <RefreshCw className="size-4" />}</Button>}
        <Button size="sm" variant="ghost"
          onClick={() => setEditing({ group: group === 'coding-plan' ? group : 'api' })} data-testid={addId}>
          <Plus aria-hidden="true" className="size-4" />{translate(group === 'coding-plan' && nativeSignedIn ? 'customModels.addAnotherAccount' : add)}
        </Button>
      </span>} footer={feedback?.group === group ? <SettingsNote role="status">{feedback.text}</SettingsNote> : undefined}>
      {group === 'coding-plan' && accountAgents.sort((a, b) => Number(a.id === 'claude') - Number(b.id === 'claude')).map(agent => (
        <SubscriptionConnections key={agent.id} agent={agent} machine={machine} modelRows />
      ))}
      {group === 'coding-plan' && <PlansStillReading agents={agentsReading} accountsRead={accountsRead} />}
      {group === 'coding-plan' && planAgents.map(agent => <DetectedCodingPlan key={agent.id} agent={agent} machine={machine} enabled={accountsRead} />)}
      {group === 'custom' && providedModels}
      {reading.state === 'error' ? (group === 'custom' ? <SettingsRow description={<ReadFailed kind="block" message={errorText(reading.error)} onRetry={refresh} />} /> : null)
        : reading.state === 'unknown' ? <SettingsRow control={<Unknown className="w-32" />} /> : <>
          {group === 'custom' && <RefreshFailed reading={reading} />}
          {group === 'custom' && providerPresets.filter(preset => preset.group === 'coding-plan').map(preset => {
            const connections = reading.value.filter(connection => isCodingPlan(connection) && connection.preset === preset.id);
            if (!connections.length) return null;
            return connections.map(connection => renderPlan(connection, vendorName(preset.name)));
          })}
          {group === 'custom' && reading.value.filter(connection => !isCodingPlan(connection)).sort((a, b) => Number(Boolean(a.pendingImport)) - Number(Boolean(b.pendingImport))).map(connection => {
            if (connection.pendingImport) return <SettingsRow key={connection.id} data-custom-connection={connection.id} title={connection.name}
              leading={connectionIcon(connection)}
              description={translate('customModels.pendingImport', { source: modelImportSource(connection) === 'claude' ? 'Claude Code' : 'Codex' })}
              control={<RowEnd><Button variant="secondary" size="sm" onClick={() => editModel(connection)}>{translate('customModels.confirm')}</Button>
                <RowMoreMenu actions={[{ label: translate('customModels.ignore'), danger: true, disabled: busy === connection.id, onSelect: () => void removeConnection(connection) }]} /></RowEnd>} />;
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
      key={'group' in editing ? editing.group : editing.id}
      machine={machine}
      group={'group' in editing ? editing.group : (providerPresets.find(preset => preset.id === editing.preset)?.group ?? 'custom')}
      connection={'group' in editing ? undefined : withLatestCatalog(editing, connections)}
      modelId={'group' in editing ? undefined : editingModel}
      manageCatalog={!('group' in editing) && !isCodingPlan(editing) && (editing.keySaved || editing.pendingImport) && editingModel === undefined}
      onClose={() => { setEditing(null); onAddClose?.(); }}
    />}
  </>;
});

/** The agents people sign in to. Saved accounts are read at once: whose they are does not wait for the CLIs to be looked for. */
function useAccountAgents() {
  const reading = useAgents();
  const offered = useOfferedAgents();
  const agents = valueOf(reading);
  const accountAgents = (agents ?? valueOf(offered))?.filter(agent => agent.id === 'claude' || agent.id === 'codex' || agent.id === 'antigravity') ?? [];
  return { reading, agents, accountAgents };
}

/** One line for the whole group while more plans may still turn up: it ends when the CLIs have been looked for and the accounts read, or says why the look failed. */
function PlansStillReading({ agents, accountsRead }: { agents: ReturnType<typeof useAgents>; accountsRead: boolean }) {
  const { translate } = useSessionMessages();
  if (agents.state === 'error') return <SettingsRow description={<ReadFailed kind="block" message={errorText(agents.error)} onRetry={agents.retry} />} />;
  if (accountsRead && agents.state !== 'unknown') return null;
  return <SettingsRow data-testid="coding-plan-reading" description={<span className="gg-loading-line" aria-busy="true">{translate('customModels.plansReading')}</span>} />;
}

const DetectedCodingPlan = observer(function DetectedCodingPlan({ agent, machine, enabled }: { agent: AgentPayload; machine: string | null; enabled: boolean }) {
  const { translate } = useSessionMessages();
  const plan = valueOf(useSubscriptionPlan(machine, agent.id, enabled));
  if (plan?.payer !== 'subscription') return null;
  return <SettingsRow data-coding-provider={agent.id} leading={<AppIcon id={agent.id} size={20} />}
    title={planLabel(plan, translate) ?? translate('subscriptions.payer.subscription')}
    description={translate('customModels.fromAgentCli', { agent: agent.name })} />;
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
      manageLabel={manageLabel} onManage={onEdit} endAction={<>{!connection.confirmedAt && <Button variant="secondary" size="sm" onClick={onEdit}>{translate('customModels.review')}</Button>}
        <RowMoreMenu actions={[{ label: translate('customModels.test'), disabled: busy, onSelect: onTest },
          { label: translate('customModels.remove'), danger: true, disabled: busy, onSelect: onRemove }]} /></>} />
  </div>;
}

/** A model source's row: the whole row opens its models; its end keeps the next step and •••, or a › when there is none. */
export function ModelProviderRow({ icon, name, description, manageLabel, onManage, endAction, manageTestId }: {
  icon: ReactNode; name: ReactNode; description?: ReactNode; manageLabel: string; onManage: () => void; endAction?: ReactNode; manageTestId?: string;
}) {
  return <SettingsRow className="gg-model-connection-header" leading={icon} title={name} description={description}
    aria-label={manageLabel} data-testid={manageTestId} onClick={onManage}
    control={endAction ? <RowEnd>{endAction}</RowEnd> : <ChevronRight size={16} aria-hidden="true" className="gg-settings-row-chevron" />} />;
}

/** A clickable row's end: its buttons act on their own, without also opening the row. */
function RowEnd({ children }: { children: ReactNode }) {
  return <div className="gg-model-row-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>{children}</div>;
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
