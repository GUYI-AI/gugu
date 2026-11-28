import { refreshFailure } from '@/lib/replica';
import { vendorName } from '@/i18n/vendorName';
import type { ReactNode } from 'react';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { Button } from '@renderer/lib/ui/button';
import { Spinner } from '@renderer/lib/ui/spinner';
import { DialogHeader, DialogTitle } from '@renderer/lib/ui/dialog';
import { openWebLink } from '@renderer/lib/open-web-link';
import { useManagementAgent } from '@renderer/lib/stores/use-agents';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { agentMarketCategoryOf } from '@shared/extensions/catalog';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { InstallSection, type AgentInstallationHeader } from '@renderer/features/settings/agents-page/InstallSection';
import { useAgentUninstallConfirmation } from '@renderer/features/settings/agents-page/agent-uninstall-confirmation';
import { AgentLookupLine } from '@renderer/features/settings/agents-page/agent-lookup-line';
import { SettingsGroup } from '@/components/settings/SettingsPrimitives';
import { AgentHomeRow } from '@renderer/features/settings/subscriptions/AgentHomeRow';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { DeviceScopeNoticeLine } from '@renderer/features/remote-hosts/device-scope-picker';
import { MarketDetailCard } from './market-detail-dialog';
import { MarketAgentDevices } from './market-detail-agent-devices';
import { marketAgentDescription } from './market-agent-description';

const SOURCE_LABELS = {
  local: 'agentsPage.sourceLocal',
  managed: 'agentsPage.sourceManaged',
  custom: 'agentsPage.sourceCustom',
} as const;

function agentVersion(version: string | null | undefined) {
  return version ? `v${version.replace(/^v/, '')}` : null;
}

type AdvancedSettings = { advancedOpen: boolean; onToggleAdvanced: () => void };

export function MarketAgentDetail({ agentId, titleId, onCreate, ...advanced }: {
  agentId: string; titleId: string; onCreate: () => void;
} & AdvancedSettings) {
  const { translate } = useSessionMessages();
  const reading = useManagementAgent(agentId);
  const host = useLibraryHost();
  const notice = deviceScopeNotice({ remote: host.remote, error: refreshFailure(reading), hasData: reading.state === 'value' && !!reading.value, now: Date.now() }, translate);
  const readOnly = host.remote?.online === false || !!notice?.readOnly;
  const noticeLine = notice && <DeviceScopeNoticeLine notice={{ ...notice, inHeading: false }} onRetry={reading.state === 'unknown' ? undefined : () => void reading.retry?.()} />;
  if (reading.state !== 'value' || !reading.value) {
    return (
      <><DialogHeader showCloseButton={false}>
        <DialogTitle id={titleId} role="status">{translate(
          reading.state === 'unknown' ? 'extensions.loading' : reading.state === 'error' ? 'agentsPage.detailLoadFailed' : 'agentsPage.detailUnavailable'
        )}</DialogTitle>
      </DialogHeader>{noticeLine}</>
    );
  }
  const agent = reading.value;
  return (
    <fieldset disabled={readOnly} className="contents" data-read-only={readOnly || undefined}><InstallSection
      manageOldVersions
      agentId={agentId}
      agentPayload={agent}
      installOptions={agent.installOptions}
      renderPage={(installation) => <AgentCard {...advanced} titleId={titleId} agent={agent} installation={installation} onCreate={onCreate} notice={noticeLine} readOnly={readOnly} />}
    /></fieldset>
  );
}

function AgentCard({ titleId, agent, installation, onCreate, notice, readOnly, advancedOpen, onToggleAdvanced }: {
  titleId: string;
  agent: AgentPayload;
  installation: AgentInstallationHeader;
  onCreate: () => void;
  notice: ReactNode;
  readOnly: boolean;
} & AdvancedSettings) {
  const { translate, locale } = useSessionMessages();
  const host = useLibraryHost();
  const { confirmation, requestUninstall } = useAgentUninstallConfirmation();
  const { installed, runnable, install, update, uninstall, busy, installing, updating, uninstalling, version, source, failure, check } = installation;
  const terminalConfiguration = agent.id === 'claude' || agent.id === 'codex';

  const actions = installing || updating || uninstalling ? (
    <Button disabled aria-busy>
      <Spinner size="sm" />
      {translate(uninstalling ? 'extensions.uninstalling' : updating ? 'marketDetail.updating' : 'agentsPage.installingToGuguHome')}
    </Button>
  ) : installed ? (
    <>
      <Button disabled={busy || !runnable} onClick={onCreate}>{translate('sidebar.createAgent')}</Button>
      {update && <Button variant="outline" disabled={busy} onClick={update}>{translate(failure ? 'extensions.retry' : 'extensions.updateAction')}</Button>}
    </>
  ) : update || install ? (
    <Button disabled={busy} onClick={update ?? install}>{translate(failure ? 'extensions.retry' : update ? 'extensions.updateAction' : 'extensions.installAction')}</Button>
  ) : agent.installDocs ? (
    <Button variant="outline" onClick={() => { if (agent.installDocs) openWebLink(agent.installDocs, 'app'); }}>
      {translate('agentsPage.installDocsLink')}
    </Button>
  ) : undefined;
  const failureNote = failure && !busy && (
    <div role="alert" className="text-sm text-foreground-destructive">
      {failure.message}
      {failure.diagnostic && (
        <details className="mt-1 text-xs text-foreground-muted">
          <summary className="cursor-pointer">{translate('agentsPage.errorDetails')}</summary>
          <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all">{failure.diagnostic}</pre>
        </details>
      )}
    </div>
  );

  return (
    <>
      <MarketDetailCard titleId={titleId} showCloseButton={false}
        name={agent.name}
        publisher={agent.publisher ? translate('marketDetail.agentPublisher', { publisher: vendorName(agent.publisher) }) : undefined}
        icon={<AppIcon id={agent.id} size={68} dimmed={!installed} />}
        actions={actions}
        devices={<>
          <MarketAgentDevices agentId={agent.id} />
          {installed && (
            <Button variant="outline" aria-pressed={advancedOpen} className="aria-pressed:bg-row-selected aria-pressed:text-foreground"
              onClick={onToggleAdvanced} data-testid="agent-advanced-settings">
              {translate('agentsPage.advancedSettings')}
            </Button>
          )}
        </>}
        facts={[
          { label: translate('extensions.stripVersion'), value: agentVersion(version) ?? '—' },
          { label: translate('agentsPage.sourceHeading'), value: source ? translate(SOURCE_LABELS[source]) : '—' },
          { label: translate('extensions.infoCategory'), value: translate(agentMarketCategoryOf(agent.id) === 'general' ? 'agentsPage.detailGeneral' : 'agentsPage.detailCoding') },
        ]}
        subtitle={marketAgentDescription(agent, locale)}
        notice={<>{notice}{failureNote}{!failure && !busy && !runnable && agent.lookup && <AgentLookupLine lookup={agent.lookup} onCheck={check} />}</>}
        onUninstall={uninstall && !busy ? () => requestUninstall(agent.name, uninstall) : undefined}
        alternate={installed ? { shown: advancedOpen, view: installation.advanced } : undefined}
      >
        {installed && (terminalConfiguration || installation.managedVersions) && <SettingsGroup>
          {terminalConfiguration && <AgentHomeRow providerId={agent.id} machine={host.remote?.deviceId ?? null} disabled={readOnly || busy} />}
          {installation.managedVersions}
        </SettingsGroup>}
        {/* Right after a download this is where a person signs the engine in (or adds a key). */}
        {installation.connections}
      </MarketDetailCard>
      {confirmation}
    </>
  );
}
