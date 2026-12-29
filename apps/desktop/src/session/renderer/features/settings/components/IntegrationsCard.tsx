import { UI_EVENTS } from '@/lib/uiEvents';
import React, { useMemo } from 'react';
import { MarketConnectorDetail } from '@renderer/features/apps/panel/market-detail-connector';
import { IntegrationIcon } from '@renderer/features/integrations/integration-icon';
import { integrationErrorText } from '@renderer/features/integrations/integration-display';
import { keptByPlatform } from '@renderer/features/integrations/integration-setup-model';
import { integrationSections } from '@renderer/features/integrations/integration-sections';
import { ConnectorMarketCatalog } from '@renderer/features/apps/panel/connector-market-catalog';
import { connectorState } from '@/components/connections/connector-status';
import type { ConnectedApp } from '@/components/connections/connected-apps';
import { useWechatApp } from '@/components/connections/useWechatApp';
import { OwnerConnectorMarketDetail } from '@/components/connections/OwnerConnectorMarketDetail';
import { useConnectionMutationAllowed } from '@/components/connections/connection-mutation-context';
import { ChannelBrandIcon } from '@/components/settings/channels/ChannelBrandIcon';
import { useIntegrationsContext, type IntegrationMetadata } from '@renderer/features/integrations/integrations-provider';
import { PageLoading } from '@renderer/lib/components/page-layout';
import { AwaitingNetwork } from '@/components/connection/LinkDown';
import { ReadFailedLine } from '@renderer/lib/ui/read-failed-line';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { messageForUser } from '@/lib/userFacingError';
import type { IntegrationAccountSummary } from '@renderer/features/integrations/use-integration-accounts';
import { NEW_SESSION_DRAFT_KEY, composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { useLibraryHost, type LibraryHost } from '@renderer/features/library/library-host';
import { DeviceScopeNoticeLine } from '@renderer/features/remote-hosts/device-scope-picker';
import { deviceScopeNotice } from '@renderer/features/remote-hosts/device-scope-notice';
import { sortGitHubAccountsByDefault } from '@renderer/features/projects/components/github-account-select-model';
import type { Reading } from '@/lib/replica';
import type { GitHubAccountSummary } from '@shared/github';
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

type IntegrationContext = ReturnType<typeof useIntegrationsContext>;
type Translate = ReturnType<typeof useSessionMessages>['translate'];
type GitHubAccounts = Reading<GitHubAccountSummary[]>;

function integrationCardActions({
  host, inSettings, translate, navigate, showIntegrationSetup, showConnectGitHub, showConfirm, disconnectIntegration,
}: {
  host: LibraryHost;
  inSettings: boolean;
  translate: Translate;
  navigate: ReturnType<typeof useNavigate>['navigate'];
  showIntegrationSetup: ReturnType<typeof useShowModal<'integrationSetupModal'>>;
  showConnectGitHub: ReturnType<typeof useShowModal<'githubConnectModal'>>;
  showConfirm: ReturnType<typeof useShowModal<'confirmActionModal'>>;
  disconnectIntegration: IntegrationContext['disconnectIntegration'];
}) {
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

  return {
    credentialNotice,
    confirmDisconnect,
    confirmDisconnectAccount,
    tryPlaybook,
    connectGitHub: () => showConnectGitHub({ host: modalHost }),
    connect: (integration: string) => showIntegrationSetup({ integration, host: modalHost }),
    edit: (integration: string, account: IntegrationAccountSummary) =>
      showIntegrationSetup({ integration, host: modalHost, editAccount: { accountId: account.accountId, fields: account.fields } }),
  };
}

type IntegrationActions = ReturnType<typeof integrationCardActions>;
type RowState = Pick<IntegrationContext,
  'connectionStatus' | 'configuredConnections' | 'isCheckingConfiguredConnections' | 'isIntegrationMutating' | 'disconnectIntegration'
>;
type RowContent = Omit<IntegrationItem, 'isMutating' | 'multiAccount' | 'onConnect'>;

function integrationItem(
  integration: IntegrationMetadata, state: RowState, readOnly: boolean,
  accounts: GitHubAccounts, actions: IntegrationActions, translate: Translate,
): IntegrationItem {
  const { id, name, description, icon, features, agentUse } = integration;
  // A saved connection awaiting its status check stays unknown. ❌ Show a disconnected error before the check.
  const status = state.connectionStatus?.[id];
  const isConfigured = state.configuredConnections?.[id] === true;
  const known = state.configuredConnections !== null && (id in state.configuredConnections || !state.isCheckingConfiguredConnections);
  const extras: { abilities?: IntegrationItem['abilities'] | null; playbooks?: IntegrationItem['playbooks'] | null } = integration;
  const common: RowContent = {
    id, name, description, icon, features, agentUse, readOnly, isConfigured, isConfigurationKnown: known,
    connectionError: isConfigured && status ? integrationErrorText(translate, name, status) : undefined,
    connectionErrorDetail: isConfigured ? status?.error : undefined,
    displayName: status?.displayName, displayDetail: status?.displayDetail,
    abilities: extras.abilities ?? [], playbooks: extras.playbooks ?? [], onTryPlaybook: actions.tryPlaybook,
  };
  return id === 'github'
    ? githubIntegrationItem(common, accounts, actions)
    : serviceIntegrationItem(integration, common, state, actions);
}

function githubIntegrationItem(common: RowContent, accounts: GitHubAccounts, actions: IntegrationActions): IntegrationItem {
  // Once read, the default account’s login supersedes the connection status’s display name.
  return {
    ...common, isMutating: false, multiAccount: false, onConnect: actions.connectGitHub,
    displayName: (accounts.state === 'value' ? accounts.value[0]?.login : undefined) ?? common.displayName,
  };
}

function serviceIntegrationItem(
  integration: IntegrationMetadata, common: RowContent,
  { isIntegrationMutating, disconnectIntegration }: RowState, actions: IntegrationActions,
): IntegrationItem {
  const { id, name, readOnly } = common;
  const { disconnectCredentialLabel: credential } = integration;
  const platform = keptByPlatform(integration);
  const hasForm = integration.auth.methods.some(method => method.kind === 'form');
  const extras: { multiAccount?: boolean | null } = integration;
  return {
    ...common, isMutating: isIntegrationMutating(id), multiAccount: extras.multiAccount ?? false,
    onConnect: () => actions.connect(id),
    onDisconnect: readOnly ? undefined : () => actions.confirmDisconnect({
      name, credential, platform, onDisconnect: () => { void disconnectIntegration(id); },
    }),
    ...(!readOnly && { onDisconnectAccount: (accountId: string, label: string) =>
      actions.confirmDisconnectAccount(id, accountId, label, hasForm, { name, label: credential, platform }) }),
    ...(hasForm && !readOnly && { onEditAccount: (account: IntegrationAccountSummary) => actions.edit(id, account) }),
  };
}

function renderIntegrationMarketDetail(
  item: IntegrationItem, metadata: IntegrationMetadata | undefined, host: LibraryHost, accounts: GitHubAccounts,
  state: Pick<IntegrationContext, 'connectionStatus' | 'reloadConnections' | 'disconnectIntegration'>,
  translate: Translate, credentialNotice: IntegrationActions['credentialNotice'], closeDrawer: () => void,
) {
  const { id, name, icon, description, isMutating, connectionError, abilities, playbooks, onTryPlaybook } = item;
  const platform = keptByPlatform(metadata);
  const credential = metadata?.disconnectCredentialLabel;
  return <MarketConnectorDetail
    key={id} id={id} name={name} description={description}
    icon={<IntegrationIcon provider={id} icon={icon} size={68} />}
    connected={state.connectionStatus?.[id]?.connected === true} readOnly={item.readOnly || isMutating}
    status={connectionError} abilities={abilities} playbooks={playbooks}
    local={{ host, deviceId: host.remote?.deviceId ?? null }}
    readDevice={platform ? undefined : async ({ host: target }) => (await configuredOnHost.fetch(target.key))[id] === true}
    onConnected={state.reloadConnections}
    onDisconnect={id === 'github' ? async () => {
      for (const { accountId } of accounts.state === 'value' ? accounts.value : []) {
        const result = await host.github.removeAccount(accountId);
        if (!result.success) throw new Error(result.error);
      }
      state.reloadConnections();
    } : async () => { await state.disconnectIntegration(id); }}
    disconnectDescription={credential || platform
      ? translate('integrations.disconnectLoseAccess', { name }) + credentialNotice(name, credential, platform)
      : undefined}
    onTryPlaybook={onTryPlaybook} onClose={closeDrawer}
  />;
}

function renderConnectorCatalog(
  integrations: IntegrationItem[], metadata: IntegrationMetadata[],
  { listError, hasList, configuredConnections, connectionStatus }: Pick<IntegrationContext, 'listError' | 'hasList' | 'configuredConnections' | 'connectionStatus'>,
  open: (id: string | null) => void, translate: Translate, wechat: ConnectedApp | null,
) {
  if (listError && !hasList) return <div className="mk-status" role="alert">{translate('apps.connectorDirectoryUnavailable')}</div>;
  return <ConnectorMarketCatalog
    apps={[...integrations.map(item => ({
      id: item.id, name: item.name, description: item.description, catalog: metadata.find(({ id }) => id === item.id)?.catalog,
      saved: item.isConfigured,
      state: connectorState(configuredConnections !== null ? item.isConfigured : undefined, connectionStatus?.[item.id]),
    })), ...(wechat ? [wechat] : [])]}
    icon={(app, size) => {
      const item = integrations.find(({ id }) => id === app.id)
      return item ? <IntegrationIcon provider={item.id} icon={item.icon} size={size} /> : <ChannelBrandIcon kind="wechat" size={size} />
    }}
    open={open}
  />;
}

function renderIntegrationGroups(
  { connected, available, uiOnly }: ReturnType<typeof integrationSections<IntegrationItem>>,
  selected: string | null, select: (id: string | null) => void, translate: Translate,
) {
  const cards = (items: IntegrationItem[]) => items.map(integration =>
    <IntegrationGridCard key={integration.id} integration={integration} selected={integration.id === selected}
      onSelect={() => select(integration.id)} />);
  return <div className="space-y-8">
    {connected.length > 0 && <IntegrationSection title={translate('integrations.sectionAdded')}>{cards(connected)}</IntegrationSection>}
    <IntegrationSection title={translate('integrations.sectionAvailable')}>{cards(available)}</IntegrationSection>
    {uiOnly.length > 0 && <IntegrationSection title={translate('integrations.sectionUiOnly')} hint={translate('integrations.sectionUiOnlyHint')}>
      {cards(uiOnly)}
    </IntegrationSection>}
  </div>;
}

const IntegrationsCard: React.FC<{ inSettings?: boolean; inlineDetail?: boolean; initialConnectorId?: string; market?: boolean }> = ({ inSettings = false, inlineDetail = false, initialConnectorId, market = false }) => {
  const state = useIntegrationsContext();
  const { integrations: metadata, listError, hasList, reloadList, disconnectIntegration } = state;
  const host = useLibraryHost();
  const githubAccountsReading = useGitHubAccounts();
  const sortedGithubAccounts = useMemo(
    (): Reading<GitHubAccountSummary[]> =>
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
  const wechat = useWechatApp();
  const mutationAllowed = useConnectionMutationAllowed();
  const notice = deviceScopeNotice(
    { remote: host.remote, error: listError, hasData: hasList, cloud: remoteHostsStore.cloudScope(host.remote?.deviceId) },
    translate
  );

  const { navigate } = useNavigate();

  const actions = integrationCardActions({
    host, inSettings, translate, navigate, showIntegrationSetup, showConnectGitHub, showConfirm, disconnectIntegration,
  });

  // The settings sheets live at the root, so commands carry the remote host explicitly (#6264).
  // #7210: List agent-only providers too, including Feishu and Tencent Docs. ❌ Filter by whether they track issues.
  const integrations = (metadata ?? []).map(integration => integrationItem(integration, state, !!notice?.readOnly, sortedGithubAccounts, actions, translate));
  const selectedIntegration = selectedProvider ? (integrations.find(item => item.id === selectedProvider) ?? null) : null;
  const selectedMetadata = selectedIntegration && metadata?.find(({ id }) => id === selectedIntegration.id);
  const closeDrawer = () => setSelectedProvider(null);
  const marketDetail = market && (wechat && selectedProvider === wechat.id
    ? <OwnerConnectorMarketDetail app={wechat} host={host} deviceId={null} readOnly={!mutationAllowed} onClose={closeDrawer} />
    : selectedIntegration && renderIntegrationMarketDetail(
      selectedIntegration, selectedMetadata || undefined, host, sortedGithubAccounts, state, translate, actions.credentialNotice, closeDrawer,
    ));
  // An offline, old or unreachable host with no confirmed list shows status. ❌ Paint a false list of available connectors.
  if (notice && !hasList) return <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />;
  // A first read shows loading or an explicit failure with retry. ❌ Treat unread as an empty catalog.
  if (!metadata) return listError ? <ReadFailedLine message={messageForUser(listError)} onRetry={reloadList} /> : <AwaitingNetwork><PageLoading /></AwaitingNetwork>;

  const detail = selectedIntegration && <IntegrationDetailSidebar
    integration={selectedIntegration} githubAccounts={sortedGithubAccounts} onClose={closeDrawer}
  />;
  return renderIntegrationView({
    notice,
    listError,
    reloadList,
    detail,
    marketDetail,
    market,
    inlineDetail,
    closeDrawer,
    renderList: () => market
      ? renderConnectorCatalog(integrations, metadata, state, setSelectedProvider, translate, wechat)
      : renderIntegrationGroups(integrationSections(integrations), selectedProvider, setSelectedProvider, translate),
  });
};

function renderIntegrationView({
  notice, listError, reloadList, detail, marketDetail, market, inlineDetail, closeDrawer, renderList,
}: {
  notice: ReturnType<typeof deviceScopeNotice>;
  listError: unknown;
  reloadList: IntegrationContext['reloadList'];
  detail: React.ReactElement | null;
  marketDetail: React.ReactNode;
  market: boolean;
  inlineDetail: boolean;
  closeDrawer: () => void;
  renderList: () => React.ReactNode;
}) {
  if (!market && inlineDetail && detail) return <TooltipProvider delay={150}>{detail}</TooltipProvider>;

  return (
    <TooltipProvider delay={150}>
      {notice ? <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />
        : <RefreshFailed error={listError instanceof Error ? listError : null} onRetry={reloadList} />}
      {renderList()}
      {marketDetail}
      {!market && !inlineDetail && <Drawer open={!!detail} onOpenChange={(open) => !open && closeDrawer()}>
        <DrawerContent>{detail}</DrawerContent>
      </Drawer>}
    </TooltipProvider>
  );
}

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
