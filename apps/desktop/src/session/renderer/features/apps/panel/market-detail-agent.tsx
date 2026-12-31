import { managementAgent } from '@renderer/lib/stores/agent-replicas';
import { Tabs } from '@base-ui/react/tabs';
import { refreshFailure } from '@/lib/replica';
import { MODAL_CLOSE_TOP } from '@/components/ui/modalGeometry';
import { vendorName } from '@/i18n/vendorName';
import { Ellipsis, RotateCcw, Trash2 } from '@/lib/icons';
import type { ReactNode } from 'react';
import { AppIcon } from '@renderer/lib/components/app-icon';
import { Badge } from '@renderer/lib/ui/badge';
import { Button } from '@renderer/lib/ui/button';
import { DialogTitle } from '@renderer/lib/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu';
import { useManagementAgent } from '@renderer/lib/stores/use-agents';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { agentMarketCategoryOf } from '@shared/extensions/catalog';
import { InstallSection, type AgentInstallationHeader } from '@renderer/features/settings/agents-page/InstallSection';
import { useConfirmAgentUninstall } from '@renderer/features/settings/agents-page/agent-uninstall-confirmation';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { DeviceScopeNoticeLine } from '@renderer/features/remote-hosts/device-scope-picker';
import { useMarketClosed } from '@/components/appSlot/marketShelf';
import { MarketClosedNote } from './market-closed-note';
import { marketAgentDescription } from './market-agent-description';

type Tab = 'program' | 'advanced';
const tabClassName = 'flex h-8 items-center gap-2 rounded-md px-3 text-sm text-foreground-muted outline-offset-2 data-active:bg-background data-active:text-foreground';

export function MarketAgentDetail({ agentId, titleId, devices, tab, onTabChange }: {
  agentId: string;
  titleId: string;
  devices: ReactNode;
  tab: Tab;
  onTabChange: (tab: Tab) => void;
}) {
  const { translate, locale } = useSessionMessages();
  const confirmUninstall = useConfirmAgentUninstall();
  const reading = useManagementAgent(agentId);
  const host = useLibraryHost();
  const agent = reading.state === 'value' ? reading.value : null;
  const notice = deviceScopeNotice({ remote: host.remote, error: refreshFailure(reading), hasData: !!agent }, translate);
  const shut = useMarketClosed('agent', agentId);
  const readOnly = host.remote?.online === false || !!notice?.readOnly;

  const renderPanel = (installation?: AgentInstallationHeader) => (
    <Tabs.Root value={tab} onValueChange={onTabChange} className="flex min-h-0 flex-1 flex-col">
      <div data-slot="dialog-header" className="flex shrink-0 items-start gap-4 px-6 pt-6">
        <div className="size-[68px] shrink-0 overflow-hidden rounded-2xl [&>*]:!size-full">
          <AppIcon id={agentId} size={68} dimmed={installation?.installed === false} />
        </div>
        <div className="min-w-0 pt-1">
          <DialogTitle id={titleId} className="mr-16 break-words text-xl font-semibold">{agent?.name ?? agentId}</DialogTitle>
          {agent && <>
            <div className="mt-1 flex items-center gap-2 text-xs text-foreground-muted">
              {agent.publisher && translate('marketDetail.agentPublisher', { publisher: vendorName(agent.publisher) })}
              <Badge variant="secondary">{translate(agentMarketCategoryOf(agent.id) === 'general' ? 'agentsPage.detailGeneral' : 'agentsPage.detailCoding')}</Badge>
            </div>
            <div className="mt-2 line-clamp-2 text-sm text-foreground-muted">{marketAgentDescription(agent, locale)}</div>
          </>}
        </div>
        {installation && <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="absolute right-14" style={{ top: MODAL_CLOSE_TOP }} aria-label={translate('common.more')}
            data-testid="market-detail-more" disabled={readOnly || installation.busy} />}>
            <Ellipsis aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={installation.reset} disabled={!installation.reset}>
              <RotateCcw aria-hidden />{translate('agentsPage.resetToDefaults')}
            </DropdownMenuItem>
            {installation.uninstall && <DropdownMenuItem variant="destructive" data-testid="market-detail-uninstall" onClick={() => {
              if (agent && installation.uninstall) confirmUninstall(agent.name, installation.uninstall);
            }}><Trash2 aria-hidden />{translate('apps.uninstallAction')}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      <div className="mt-5 flex shrink-0 items-center justify-between gap-2 px-6 pb-4">
        <Tabs.List className="flex gap-1 rounded-lg bg-row-hover p-1">
          <Tabs.Tab value="program" className={tabClassName}>
            {translate('agentsPage.program')}{installation?.hasUpdate && <span role="img" aria-label={translate('agentsPage.updateAvailable')} className="size-1.5 rounded-full bg-foreground" />}
          </Tabs.Tab>
          <Tabs.Tab value="advanced" className={tabClassName} data-testid="agent-advanced-settings">{translate('agentsPage.advanced')}</Tabs.Tab>
        </Tabs.List>
        {devices}
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-y-contain px-6 pb-6">
        {notice && <DeviceScopeNoticeLine notice={{ ...notice, inHeading: false }} onRetry={async () => { await managementAgent.reread(host.remote?.deviceId ?? null, agentId); }} />}
        {installation && shut && !installation.installed ? <MarketClosedNote text={shut} /> : installation ? <fieldset disabled={readOnly} className="contents" data-read-only={readOnly || undefined}>
          <Tabs.Panel value="program" className="space-y-2">{installation.program}</Tabs.Panel>
          <Tabs.Panel value="advanced">{installation.advanced}</Tabs.Panel>
        </fieldset> : <p role="status" className="text-sm text-foreground-muted">{translate(
          reading.state === 'unknown' ? 'apps.loading' : reading.state === 'error' ? 'agentsPage.detailLoadFailed' : 'agentsPage.detailUnavailable'
        )}</p>}
      </div>
    </Tabs.Root>
  );

  return agent ? <InstallSection manageOldVersions agentId={agentId} agentPayload={agent}
    installOptions={agent.installOptions} renderPage={renderPanel} /> : renderPanel();
}
