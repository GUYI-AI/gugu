import { UI_EVENTS } from '@/lib/uiEvents';
import React, { useMemo } from 'react';
import { MarketConnectorDetail } from '@renderer/features/extensions/panel/market-detail-connector';
import { IntegrationIcon } from '@renderer/features/integrations/integration-icon';
import { integrationErrorText } from '@renderer/features/integrations/integration-display';
import { keptByPlatform } from '@renderer/features/integrations/integration-setup-model';
import { integrationSections } from '@renderer/features/integrations/integration-sections';
import { ConnectorMarketCatalog } from '@renderer/features/extensions/panel/connector-market-catalog';
import { connectorState } from '@/components/connections/connector-status';
import { useIntegrationsContext } from '@renderer/features/integrations/integrations-provider';
import { PageLoading } from '@renderer/lib/components/page-layout';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { messageForUser } from '@/lib/userFacingError';
import type { IntegrationAccountSummary } from '@renderer/features/integrations/use-integration-accounts';
import { NEW_SESSION_DRAFT_KEY, composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { useLibraryHost } from '@renderer/features/library/library-host';
import { DeviceScopeNoticeLine } from '@renderer/features/remote-hosts/device-scope-picker';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { sortGitHubAccountsByDefault } from '@renderer/features/projects/components/github-account-select-model';
import { useGitHubAccounts } from '@renderer/lib/hooks/useGithubAccounts';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { Drawer, DrawerContent } from '@renderer/lib/ui/drawer';
import { TooltipProvider } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { configuredConnections as configuredOnHost } from '@/components/connections/connection-replicas';
import type { AgentIconAsset } from '@shared/core/agents/agent-payload';
import { IntegrationDetailSidebar } from './IntegrationDetailSidebar';
import { IntegrationGridCard } from './IntegrationGridCard';
import { useLibrarySheetSelection } from './use-library-sheet-selection';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';

export type IntegrationItem = {
  id: string;
  name: string;
  description: string;
  icon: AgentIconAsset;
  features: string[];
  isConfigured: boolean;
  isConfigurationKnown: boolean;
  isMutating: boolean;
  /** 那台机器此刻做不了事(离线 / server 太旧,#6264):照旧看得到,连 / 断都灰着。 */
  readOnly?: boolean;
  /** 按界面语言说的那句;那一家的原话在 `connectionErrorDetail`(悬停)。 */
  connectionError?: string;
  connectionErrorDetail?: string;
  displayName?: string;
  displayDetail?: string;
  onConnect: () => void;
  onDisconnect?: () => void | Promise<void>;
  /** #7240 详情「能力」「推荐玩法」(主进程按界面语言给好的字符串)。 */
  abilities: string[];
  playbooks: { title: string; prompt: string }[];
  /** 连上以后 agent 能不能直接用(主进程判定);false = 只在咕咕界面里用。不知道 = undefined。 */
  agentUse?: boolean;
  /** 一家能连几个账号(邮箱):详情逐个列账号、「添加另一个账号」。 */
  multiAccount: boolean;
  /** 填表连的那几家:「编辑凭据」(预填不保密的那几项,授权码留空沿用)。 */
  onEditAccount?: (account: IntegrationAccountSummary) => void;
  /** 多账号里断开一个(「只会断开 %s」)。 */
  onDisconnectAccount?: (accountId: string, label: string) => void;
  /** 「试试看」:开一个新任务,输入框里填好这句话。只在本机。 */
  onTryPlaybook?: (prompt: string) => void;
};

const IntegrationsCard: React.FC<{ inSettings?: boolean; inlineDetail?: boolean; initialConnectorId?: string; marketQuery?: string }> = ({ inSettings = false, inlineDetail = false, initialConnectorId, marketQuery }) => {
  const {
    connectionStatus,
    configuredConnections,
    isCheckingConfiguredConnections,
    disconnectIntegration,
    integrations: integrationMetadata,
    isIntegrationMutating,
    listError,
    hasList,
    reloadList,
    reloadConnections,
  } = useIntegrationsContext();
  // #6264 资源库看的是别的机器:连 / 断的是那台机器上的集成;弹窗带上它(弹窗挂在应用根上,自己拿不到)。
  const host = useLibraryHost();
  const githubAccountsReading = useGitHubAccounts();
  const sortedGithubAccounts = useMemo(
    () =>
      githubAccountsReading.state === 'value'
        ? { ...githubAccountsReading, value: sortGitHubAccountsByDefault(githubAccountsReading.value) }
        : githubAccountsReading,
    [githubAccountsReading]
  );
  const [selectedProvider, setSelectedProvider] = useLibrarySheetSelection(inSettings, initialConnectorId);
  const showIntegrationSetup = useShowModal('integrationSetupModal');
  const showConnectGitHub = useShowModal('githubConnectModal');
  const showConfirm = useShowModal('confirmActionModal');
  const { translate } = useSessionMessages();
  const notice = deviceScopeNotice(
    { remote: host.remote, error: listError, hasData: hasList, now: Date.now(), cloud: remoteHostsStore.cloudScope(host.remote?.deviceId) },
    translate
  );

  const { navigate } = useNavigate();

  const modalHost = host.remote ? host : undefined;
  // #7240 断开确认的话:「要断开与 %s 的连接吗?」「agent 将无法再访问你的 %s 数据。」;
  // 存着凭据的(填表连的)再补一句「只删咕咕存的,要让授权码失效去对方那边撤」。
  // #921 平台保管的那几家改说「所有设备都会断开;要作废凭据本身去对方控制台删」。
  const credentialNotice = (name: string, credential: string | undefined, platform: boolean) =>
    platform
      ? translate('integrations.platformDisconnectNotice', { name, credential: credential ?? name })
      : translate('integrations.credentialsDeleteNotice');
  const confirmDisconnect = ({
    name,
    credential,
    platform,
    onDisconnect,
  }: {
    name: string;
    credential?: string;
    platform: boolean;
    onDisconnect: () => void | Promise<void>;
  }) => {
    const loseAccess = translate('integrations.disconnectLoseAccess', { name });
    showConfirm({
      // @@@raw provider name — integration 名与凭据类型名是 provider 数据,只做插值。
      title: translate('integrations.disconnectConfirmTitle', { name }),
      description: credential || platform ? `${loseAccess}${credentialNotice(name, credential, platform)}` : loseAccess,
      confirmLabel: translate('integrations.disconnect'),
      onSuccess: () => {
        void onDisconnect();
      },
    });
  };

  const confirmDisconnectAccount = (
    provider: string,
    accountId: string,
    label: string,
    hasCredential: boolean,
    credential?: { name: string; label?: string; platform: boolean }
  ) => {
    const only = translate('integrations.disconnectAccountDescription', { account: label });
    showConfirm({
      title: translate('integrations.disconnectAccountTitle'),
      // @@@raw account label — 账号名是用户数据(邮箱地址),只做插值。
      description: hasCredential
        ? `${only}${credential ? credentialNotice(credential.name, credential.label, credential.platform) : translate('integrations.credentialsDeleteNotice')}`
        : only,
      confirmLabel: translate('integrations.disconnect'),
      onSuccess: () => {
        void disconnectIntegration(provider, accountId);
      },
    });
  };

  // 「试试看」:与扩展的「对 agent 说」同一条路 —— 新建任务那一页读这一格草稿。
  // 连在别的机器(助理的云电脑)上的,任务也开在那台:连接只在那台的会话里有,开在本机 agent 用不上。
  const tryPlaybook = (prompt: string) => {
    composerDrafts.set(NEW_SESSION_DRAFT_KEY, prompt);
    if (host.remote) remoteHostsStore.requestNewSession(host.remote.deviceId);
    if (inSettings) {
      window.dispatchEvent(new Event(UI_EVENTS.closeSettings));
      window.dispatchEvent(new Event(UI_EVENTS.sessionpageReveal));
    }
    navigate('new-session');
  };

  // The last confirmed list stays visible after a refresh failure. Before the first successful read, show only its status.
  if (notice && !hasList) return <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />;
  if (!integrationMetadata) return listError ? <ReadFailedLine message={messageForUser(listError)} onRetry={reloadList} /> : <PageLoading />;

  const readOnly = !!notice?.readOnly;
  const integrations = integrationMetadata.map((integration): IntegrationItem => {
    const { id: provider, name, description, icon, features, agentUse, disconnectCredentialLabel: credential } = integration;
    // An older machine can still list the provider without the newer capabilities.
    const extras: { abilities?: IntegrationItem['abilities'] | null; playbooks?: IntegrationItem['playbooks'] | null; multiAccount?: boolean | null } = integration;
    const status = connectionStatus?.[provider];
    const isConfigured = configuredConnections?.[provider] === true;
    const common = {
      id: provider, name, description, icon, features, agentUse, readOnly, isConfigured,
      isConfigurationKnown: configuredConnections !== null && (provider in configuredConnections || !isCheckingConfiguredConnections),
      connectionError: isConfigured && status ? integrationErrorText(translate, name, status) : undefined,
      connectionErrorDetail: isConfigured ? status?.error : undefined,
      displayDetail: status?.displayDetail, abilities: extras.abilities ?? [], playbooks: extras.playbooks ?? [],
      onTryPlaybook: tryPlaybook,
    };
    if (provider === 'github') return {
      ...common, isMutating: false, multiAccount: false,
      displayName: (sortedGithubAccounts.state === 'value' ? sortedGithubAccounts.value[0]?.login : undefined) ?? status?.displayName,
      onConnect: () => showConnectGitHub({ host: modalHost }),
    };
    const hasForm = integration.auth.methods.some(method => method.kind === 'form');
    const platform = keptByPlatform(integration);
    return {
      ...common, isMutating: isIntegrationMutating(provider), multiAccount: extras.multiAccount ?? false,
      displayName: status?.displayName,
      onConnect: () => showIntegrationSetup({ integration: provider, host: modalHost }),
      onDisconnect: readOnly ? undefined : () => confirmDisconnect({
        name, credential, platform, onDisconnect: () => { void disconnectIntegration(provider); },
      }),
      ...(!readOnly && {
        onDisconnectAccount: (accountId: string, label: string) => confirmDisconnectAccount(provider, accountId, label, hasForm, {
          name, label: credential, platform,
        }),
      }),
      ...(hasForm && !readOnly && {
        onEditAccount: ({ accountId, fields }: IntegrationAccountSummary) =>
          showIntegrationSetup({ integration: provider, host: modalHost, editAccount: { accountId, fields } }),
      }),
    };
  });
  const closeDrawer = () => setSelectedProvider(null);
  const selected = selectedProvider ? integrations.find(integration => integration.id === selectedProvider) : undefined;
  const detail = selected ? <IntegrationDetailSidebar integration={selected} githubAccounts={sortedGithubAccounts} onClose={closeDrawer} /> : null;

  const marketDetail = (item: IntegrationItem) => {
    const { id, name, icon, description, isMutating, connectionError, abilities, playbooks, onTryPlaybook } = item;
    const metadata = integrationMetadata.find(integration => integration.id === id);
    const platform = keptByPlatform(metadata), credential = metadata?.disconnectCredentialLabel;
    return <MarketConnectorDetail
      key={id} id={id} name={name} description={description}
      icon={<IntegrationIcon provider={id} icon={icon} size={68} />}
      connected={connectionStatus?.[id]?.connected === true} readOnly={item.readOnly || isMutating}
      status={connectionError} abilities={abilities} playbooks={playbooks}
      local={{ host, deviceId: host.remote?.deviceId ?? null }}
      readDevice={platform ? undefined : async ({ host: target }) => (await configuredOnHost.fetch(target.key))[id] === true}
      onConnected={reloadConnections}
      onDisconnect={id === 'github' ? async () => {
        for (const { accountId } of sortedGithubAccounts.state === 'value' ? sortedGithubAccounts.value : []) {
          const result = await host.github.removeAccount(accountId);
          if (!result.success) throw new Error(result.error);
        }
        reloadConnections();
      } : async () => { await disconnectIntegration(id); }}
      disconnectDescription={credential || platform
        ? translate('integrations.disconnectLoseAccess', { name }) + credentialNotice(name, credential, platform)
        : undefined}
      onTryPlaybook={onTryPlaybook} onClose={closeDrawer}
    />;
  };

  const catalog = (query: string) => listError && !hasList
    ? <div className="mk-status" role="alert">{translate('extensions.connectorDirectoryUnavailable')}</div>
    : <ConnectorMarketCatalog
        apps={integrations.map(item => ({
          ...item, catalog: integrationMetadata.find(({ id }) => id === item.id)?.catalog,
          saved: item.isConfigured,
          state: connectorState(configuredConnections !== null ? item.isConfigured : undefined, connectionStatus?.[item.id]),
        }))}
        query={query} isConnectionKnown={() => configuredConnections !== null}
        icon={(app, size) => <IntegrationIcon provider={app.id} icon={app.icon} size={size} />}
        open={setSelectedProvider}
      />;
  const groups = () => {
    const { connected, available, uiOnly } = integrationSections(integrations);
    const cards = (items: IntegrationItem[]) => items.map(integration =>
      <IntegrationGridCard key={integration.id} integration={integration} selected={integration.id === selectedProvider}
        onSelect={() => setSelectedProvider(integration.id)} />);
    return <div className="space-y-8">
      {connected.length > 0 && <IntegrationSection title={translate('integrations.sectionAdded')}>{cards(connected)}</IntegrationSection>}
      <IntegrationSection title={translate('integrations.sectionAvailable')}>{cards(available)}</IntegrationSection>
      {uiOnly.length > 0 && <IntegrationSection title={translate('integrations.sectionUiOnly')} hint={translate('integrations.sectionUiOnlyHint')}>
        {cards(uiOnly)}
      </IntegrationSection>}
    </div>;
  };
  const market = marketQuery !== undefined;
  if (!market && inlineDetail && detail) return <TooltipProvider delay={150}>{detail}</TooltipProvider>;
  return <TooltipProvider delay={150}>
    {notice ? <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />
      : <RefreshFailed error={listError instanceof Error ? listError : null} onRetry={reloadList} />}
    {market ? catalog(marketQuery) : groups()}
    {market && selected && marketDetail(selected)}
    {!market && !inlineDetail && <Drawer open={!!detail} onOpenChange={open => !open && closeDrawer()}>
      <DrawerContent>{detail}</DrawerContent>
    </Drawer>}
  </TooltipProvider>;
};

function IntegrationSection({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-normal text-foreground">{title}</h3>
        {hint && <p className="text-xs text-foreground-muted">{hint}</p>}
      </div>
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}
      >
        {children}
      </div>
    </section>
  );
}

export default IntegrationsCard;
