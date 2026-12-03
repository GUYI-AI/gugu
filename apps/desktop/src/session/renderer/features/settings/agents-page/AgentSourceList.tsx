import { useId } from 'react';
import { Button } from '@renderer/lib/ui/button';
import { openWebLink } from '@renderer/lib/open-web-link';
import { Badge } from '@renderer/lib/ui/badge';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import type { AgentPayload, Installation } from '@shared/core/agents/agent-payload';
import type { HostDependencyInstallation } from '@renderer/lib/stores/use-agent-installation-statuses';
import { InstallProgressRow } from './InstallProgressRow';
import { InstallFailureDetails } from './InstallFailureDetails';
import { AgentLookupLine } from './agent-lookup-line';

export type SourceKind = 'local' | 'managed' | 'custom';

export const SOURCE_LABELS = {
  local: 'agentsPage.sourceLocal',
  managed: 'agentsPage.sourceManaged',
  custom: 'agentsPage.sourceCustom',
} as const;

export function agentVersion(version: string | null | undefined) {
  return version ? `v${version.replace(/^v/, '')}` : null;
}

export function AgentSourceList({ vm, agent, active, inUse, local, managed, busy, hasUpdate, missingCompanion, install, upgrade, onSelect }: {
  vm: HostDependencyInstallation;
  agent: AgentPayload | undefined;
  active: Installation | undefined;
  inUse: SourceKind | null;
  local: Installation | undefined;
  managed: Installation | undefined;
  busy: boolean;
  hasUpdate: boolean;
  missingCompanion?: boolean;
  install: (() => void) | undefined;
  upgrade: (() => void) | undefined;
  onSelect: (kind: SourceKind) => void;
}) {
  const { translate } = useSessionMessages();
  const group = useId();
  const failure = vm.lastInstallError ?? vm.lastUpdateError;
  const available = active?.status === 'available';
  const progressing = vm.isInstalling || vm.isUpdating;
  const latest = agentVersion(active?.latestVersion ?? agent?.latestVersion);
  const action = (vm.lastInstallError || missingCompanion) && install ? install : available ? upgrade : install ?? upgrade;
  const actionLabel = failure ? 'agentsPage.retry'
    : available && !(missingCompanion && action === install) ? 'agentsPage.programUpgrade' : 'apps.installAction';
  const copies = ([['local', local], ['managed', managed]] as const).filter(([kind, copy]) => kind === 'local' ? copy?.status === 'available' : copy || install);
  return (
    <div className="gg-settings-surface overflow-hidden" data-testid="agent-installation-row">
      <div className="flex min-h-20 items-center justify-between gap-3 px-4 py-4">
        {progressing ? <div className="w-full" data-testid="market-detail-install-progress"><InstallProgressRow progress={vm.installProgress} onCancel={() => void vm.cancelInstall()} compact /></div> : <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <strong className="text-xl font-semibold tabular-nums">
              {available ? agentVersion(active.version) ?? translate('agentsPage.sourceVersionUnknown')
                : translate(active?.status === 'error' ? 'agentsPage.stateBroken' : 'agentsPage.notInstalled')}
            </strong>
            {available && inUse && <span className="text-xs text-foreground-muted">{translate(SOURCE_LABELS[inUse])}</span>}
            {available && hasUpdate && <span className="rounded-full bg-primary-button-background px-2 py-1 text-xs text-primary-button-foreground">
              {translate('agentsPage.updateAvailable')}{latest && ` ${latest}`}
            </span>}
            {available && !hasUpdate && latest && latest === agentVersion(active.version) && <Badge variant="secondary">{translate('agentsPage.programCurrent')}</Badge>}
          </div>
          {vm.isUninstalling ? <Button disabled aria-busy>{translate('apps.uninstalling')}</Button>
            : action ? <Button size="sm" className="shrink-0" disabled={busy} onClick={action}>{translate(actionLabel)}</Button>
              : !available && agent?.installDocs && <Button size="sm" variant="outline" onClick={() => { if (agent.installDocs) openWebLink(agent.installDocs, 'app'); }}>{translate('agentsPage.installDocsLink')}</Button>}
        </>}
      </div>
      {failure && !busy && <div role="alert" className="px-4 pb-4 text-sm text-foreground-destructive">
        <p className="whitespace-pre-line break-words">{failure.message}</p>
        <InstallFailureDetails failure={failure} />
      </div>}
      {!available && !failure && !busy && agent?.lookup && <div className="px-4 pb-4"><AgentLookupLine lookup={agent.lookup} onCheck={vm.refresh} /></div>}
      {(available || progressing) && copies.length > 0 && <div role="radiogroup" aria-label={translate('agentsPage.sourceHeading')} className="grid gap-1 p-2 pt-0">
        {copies.map(([kind, copy]) => (
          <label key={kind} className="flex min-h-11 items-center gap-2 rounded-lg px-2 py-2 text-sm has-[:checked]:bg-row-selected has-[input:enabled]:cursor-pointer has-[input:enabled]:hover:bg-row-hover">
            <input type="radio" className="peer sr-only focus-visible:[&+span]:outline focus-visible:[&+span]:outline-offset-2"
              name={group} checked={kind === inUse} disabled={busy || progressing || copy?.status !== 'available'} onChange={() => onSelect(kind)} />
            <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center rounded-full border border-foreground/30 peer-checked:border-foreground peer-checked:after:size-1.5 peer-checked:after:rounded-full peer-checked:after:bg-foreground peer-checked:after:content-['']" />
            <span>{translate(SOURCE_LABELS[kind])}</span>
            <span className="text-xs tabular-nums text-foreground-muted">{copy?.status === 'available'
              ? agentVersion(copy.version) : translate(progressing ? 'agentsPage.installingToGuguHome' : 'agentsPage.programNotDownloaded')}</span>
            {kind === inUse && <span className="ml-auto text-xs text-foreground-muted">{translate('agentsPage.sourceInUse')}</span>}
          </label>
        ))}
      </div>}
    </div>
  );
}
