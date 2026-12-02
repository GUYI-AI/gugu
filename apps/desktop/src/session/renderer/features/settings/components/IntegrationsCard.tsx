import { UI_EVENTS } from '@/lib/uiEvents';
import React, { useMemo } from 'react';
import { MarketConnectorDetail } from '@renderer/features/extensions/panel/market-detail-connector';
import { IntegrationIcon } from '@renderer/features/integrations/integration-icon';
import { integrationErrorText } from '@renderer/features/integrations/integration-display';
import { keptByPlatform } from '@renderer/features/integrations/integration-setup-model';
import { integrationSections } from '@renderer/features/integrations/integration-sections';
import { ConnectorMarketCatalog } from '@renderer/features/extensions/panel/connector-market-catalog';
import { connectorState } from '@/components/connections/connector-status';
import { useIntegrationsContext, type IntegrationMetadata } from '@renderer/features/integrations/integrations-provider';
import { PageLoading } from '@renderer/lib/components/page-layout';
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
import { Sheet, SheetContent } from '@renderer/lib/ui/sheet';
import { TooltipProvider } from '@renderer/lib/ui/tooltip';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { configuredConnections as configuredOnHost } from '@/components/connections/connection-replicas';
import type { AgentIconAsset } from '@shared/core/agents/agent-payload';
import type { ConnectionStatus } from '@shared/issue-providers';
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
type RowDisplay = {
  status: ConnectionStatus | undefined;
  isConfigured: boolean;
  isConfigurationKnown: boolean;
  readOnly: boolean;
  translate: Translate;
};

function integrationItem(
  integration: IntegrationMetadata,
  state: RowState,
  readOnly: boolean,
  sortedGithubAccounts: GitHubAccounts,
  actions: IntegrationActions,
  translate: Translate,
): IntegrationItem {
  const { connectionStatus, configuredConnections, isCheckingConfiguredConnections } = state;
  const provider = integration.id;
  // A saved connection not checked yet has no status: its error line waits for the check (❌ "not connected").
  const status: ConnectionStatus | undefined = connectionStatus?.[provider];
  const isConfigured = configuredConnections?.[provider] === true;
  const hasForm = integration.auth.methods.some((method) => method.kind === 'form');
  const isConfigurationKnown = configuredConnections !== null && (provider in configuredConnections || !isCheckingConfiguredConnections);

  const display = { status, isConfigured, isConfigurationKnown, readOnly, translate };
  if (provider === 'github') return githubIntegrationItem(integration, display, sortedGithubAccounts, actions);
  return serviceIntegrationItem(integration, display, hasForm, state, actions);
}

function githubIntegrationItem(
  integration: IntegrationMetadata,
  { status, isConfigured, isConfigurationKnown, readOnly, translate }: RowDisplay,
  sortedGithubAccounts: GitHubAccounts,
  actions: IntegrationActions,
): IntegrationItem {
  const provider = integration.id;
  return {
    id: provider,
    name: integration.name,
    description: integration.description,
    icon: integration.icon,
    features: integration.features,
    isConfigured,
    isConfigurationKnown,
    isMutating: false,
    readOnly,
    connectionError: isConfigured && status ? integrationErrorText(translate, integration.name, status) : undefined,
    connectionErrorDetail: isConfigured ? status?.error : undefined,
    // The default account's login once the accounts are read; until then the connection status's own name.
    displayName: (sortedGithubAccounts.state === 'value' ? sortedGithubAccounts.value[0]?.login : undefined) ?? status?.displayName,
    displayDetail: status?.displayDetail,
    onConnect: actions.connectGitHub,
    abilities: integration.abilities ?? [],
    playbooks: integration.playbooks ?? [],
    multiAccount: false,
    agentUse: integration.agentUse,
    onTryPlaybook: actions.tryPlaybook,
  };
}

function serviceIntegrationItem(
  integration: IntegrationMetadata,
  { status, isConfigured, isConfigurationKnown, readOnly, translate }: RowDisplay,
  hasForm: boolean,
  { isIntegrationMutating, disconnectIntegration }: RowState,
  actions: IntegrationActions,
): IntegrationItem {
  const provider = integration.id;
  return {
    id: provider,
    name: integration.name,
    description: integration.description,
    icon: integration.icon,
    features: integration.features,
    isConfigured,
    isConfigurationKnown,
    isMutating: isIntegrationMutating(provider),
    readOnly,
    connectionError: isConfigured && status ? integrationErrorText(translate, integration.name, status) : undefined,
    connectionErrorDetail: isConfigured ? status?.error : undefined,
    displayName: status?.displayName,
    displayDetail: status?.displayDetail,
    abilities: integration.abilities ?? [],
    playbooks: integration.playbooks ?? [],
    multiAccount: integration.multiAccount ?? false,
    agentUse: integration.agentUse,
    onTryPlaybook: actions.tryPlaybook,
    ...(hasForm && !readOnly
      ? {
          onEditAccount: (account: IntegrationAccountSummary) => actions.edit(provider, account),
        }
      : {}),
    ...(readOnly
      ? {}
      : {
          onDisconnectAccount: (accountId: string, label: string) =>
            actions.confirmDisconnectAccount(provider, accountId, label, hasForm, {
              name: integration.name,
              label: integration.disconnectCredentialLabel,
              platform: keptByPlatform(integration),
            }),
        }),
    onConnect: () => actions.connect(provider),
    onDisconnect: readOnly
      ? undefined
      : () =>
          actions.confirmDisconnect({
            name: integration.name,
            credential: integration.disconnectCredentialLabel,
            platform: keptByPlatform(integration),
            onDisconnect: () => {
              void disconnectIntegration(provider);
            },
          }),
  };
}

function renderIntegrationMarketDetail({
  selectedIntegration, selectedMetadata, connectionStatus, host, sortedGithubAccounts, reloadConnections,
  disconnectIntegration, translate, credentialNotice, closeSheet,
}: {
  selectedIntegration: IntegrationItem;
  selectedMetadata: IntegrationMetadata | undefined;
  connectionStatus: IntegrationContext['connectionStatus'];
  host: LibraryHost;
  sortedGithubAccounts: GitHubAccounts;
  reloadConnections: IntegrationContext['reloadConnections'];
  disconnectIntegration: IntegrationContext['disconnectIntegration'];
  translate: Translate;
  credentialNotice: IntegrationActions['credentialNotice'];
  closeSheet: () => void;
}) {
  return (
    <MarketConnectorDetail
      key={selectedIntegration.id}
      id={selectedIntegration.id}
      name={selectedIntegration.name}
      description={selectedIntegration.description}
      icon={<IntegrationIcon provider={selectedIntegration.id} icon={selectedIntegration.icon} size={68} />}
      connected={connectionStatus?.[selectedIntegration.id]?.connected === true}
      readOnly={selectedIntegration.readOnly || selectedIntegration.isMutating}
      status={selectedIntegration.connectionError}
      abilities={selectedIntegration.abilities}
      playbooks={selectedIntegration.playbooks}
      local={{ host, deviceId: host.remote?.deviceId ?? null }}
      readDevice={keptByPlatform(selectedMetadata || undefined) ? undefined : async ({ host: target }) =>
        (await configuredOnHost.fetch(target.key))[selectedIntegration.id] === true}
      onConnected={reloadConnections}
      onDisconnect={selectedIntegration.id === 'github' ? async () => {
        for (const { accountId } of sortedGithubAccounts.state === 'value' ? sortedGithubAccounts.value : []) {
          const result = await host.github.removeAccount(accountId);
          if (!result.success) throw new Error(result.error);
        }
        reloadConnections();
      } : async () => { await disconnectIntegration(selectedIntegration.id); }}
      disconnectDescription={
        selectedMetadata?.disconnectCredentialLabel || keptByPlatform(selectedMetadata || undefined)
          ? translate('integrations.disconnectLoseAccess', { name: selectedIntegration.name })
            + credentialNotice(selectedIntegration.name, selectedMetadata?.disconnectCredentialLabel, keptByPlatform(selectedMetadata || undefined))
          : undefined
      }
      onTryPlaybook={selectedIntegration.onTryPlaybook}
      onClose={closeSheet}
    />
  );
}

function renderConnectorCatalog({
  listError, hasList, integrations, integrationMetadata, configuredConnections, connectionStatus, marketQuery,
  setSelectedProvider, translate,
}: {
  listError: unknown;
  hasList: boolean;
  integrations: IntegrationItem[];
  integrationMetadata: IntegrationMetadata[];
  configuredConnections: IntegrationContext['configuredConnections'];
  connectionStatus: IntegrationContext['connectionStatus'];
  marketQuery: string;
  setSelectedProvider: (id: string | null) => void;
  translate: Translate;
}) {
  return listError && !hasList ? (
    <div className="mk-status" role="alert">
      {translate('extensions.connectorDirectoryUnavailable')}
    </div>
  ) : (
    <ConnectorMarketCatalog
      apps={integrations.map((item) => ({
        ...item,
        catalog: integrationMetadata.find(({ id }) => id === item.id)?.catalog,
        saved: item.isConfigured,
        state: connectorState(configuredConnections !== null ? item.isConfigured : undefined, connectionStatus?.[item.id]),
      }))}
      query={marketQuery}
      isConnectionKnown={() => configuredConnections !== null}
      icon={(app, size) => <IntegrationIcon provider={app.id} icon={app.icon} size={size} />}
      open={setSelectedProvider}
    />
  );
}

function renderIntegrationGroups(
  { connected: connectedIntegrations, available: availableIntegrations, uiOnly: uiOnlyIntegrations }: ReturnType<typeof integrationSections<IntegrationItem>>,
  selectedProvider: string | null,
  setSelectedProvider: (id: string | null) => void,
  translate: Translate,
) {
  return (
    <div className="space-y-8">
      {connectedIntegrations.length > 0 && (
        <IntegrationSection title={translate('integrations.sectionAdded')}>
          {connectedIntegrations.map((integration) => (
            <IntegrationGridCard
              key={integration.id}
              integration={integration}
              selected={integration.id === selectedProvider}
              onSelect={() => setSelectedProvider(integration.id)}
            />
          ))}
        </IntegrationSection>
      )}

      <IntegrationSection title={translate('integrations.sectionAvailable')}>
        {availableIntegrations.map((integration) => (
          <IntegrationGridCard
            key={integration.id}
            integration={integration}
            selected={integration.id === selectedProvider}
            onSelect={() => setSelectedProvider(integration.id)}
          />
        ))}
      </IntegrationSection>

      {uiOnlyIntegrations.length > 0 && (
        <IntegrationSection
          title={translate('integrations.sectionUiOnly')}
          hint={translate('integrations.sectionUiOnlyHint')}
        >
          {uiOnlyIntegrations.map((integration) => (
            <IntegrationGridCard
              key={integration.id}
              integration={integration}
              selected={integration.id === selectedProvider}
              onSelect={() => setSelectedProvider(integration.id)}
            />
          ))}
        </IntegrationSection>
      )}
    </div>
  );
}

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
  const notice = deviceScopeNotice(
    { remote: host.remote, error: listError, hasData: hasList, now: Date.now(), cloud: remoteHostsStore.cloudScope(host.remote?.deviceId) },
    translate
  );

  const { navigate } = useNavigate();

  const actions = integrationCardActions({
    host, inSettings, translate, navigate, showIntegrationSetup, showConnectGitHub, showConfirm, disconnectIntegration,
  });

  // 注册表里的每一家都列出来(#7210):飞书、腾讯文档这类只给 agent 用的服务不是 issue 系统,
  // ❌ 再按「是不是 issue 系统」筛 —— 那样它们连卡片都没有。
  const rows = { connectionStatus, configuredConnections, isCheckingConfiguredConnections, isIntegrationMutating, disconnectIntegration };
  const integrations = (integrationMetadata ?? []).map((integration) =>
    integrationItem(integration, rows, !!notice?.readOnly, sortedGithubAccounts, actions, translate)
  );

  const groups = integrationSections(integrations);

  const selectedIntegration = selectedProvider
    ? (integrations.find((integration) => integration.id === selectedProvider) ?? null)
    : null;

  const market = marketQuery !== undefined;
  const selectedMetadata = selectedIntegration && integrationMetadata?.find(({ id }) => id === selectedIntegration.id);
  const marketDetail = market && selectedIntegration && renderIntegrationMarketDetail({
    selectedIntegration, selectedMetadata: selectedMetadata || undefined, connectionStatus, host, sortedGithubAccounts,
    reloadConnections, disconnectIntegration, translate, credentialNotice: actions.credentialNotice, closeSheet,
  });

  function closeSheet() {
    setSelectedProvider(null);
  }

  // 别的机器此刻给不出清单(离线且没读过 / server 太旧 / 问不通):只说那一句,❌ 画一排「可连接」冒充它上面什么都没连。
  if (notice && !hasList) return <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />;
  // 清单还在读:画加载态(读到了才知道哪些连着);读不到:说出来、给重试(❌ 一个空的「可用」冒充什么都没有)。
  if (!integrationMetadata) {
    return listError ? <ReadFailedLine message={messageForUser(listError)} onRetry={reloadList} /> : <PageLoading />;
  }

  const detail = selectedIntegration && <IntegrationDetailSidebar
    integration={selectedIntegration} githubAccounts={sortedGithubAccounts} onClose={closeSheet}
  />;
  return renderIntegrationView({
    notice,
    listError,
    reloadList,
    detail,
    marketDetail,
    market,
    inlineDetail,
    closeSheet,
    renderList: () => marketQuery !== undefined
      ? renderConnectorCatalog({
          listError, hasList, integrations, integrationMetadata, configuredConnections, connectionStatus, marketQuery,
          setSelectedProvider, translate,
        })
      : renderIntegrationGroups(groups, selectedProvider, setSelectedProvider, translate),
  });
};

function renderIntegrationView({
  notice, listError, reloadList, detail, marketDetail, market, inlineDetail, closeSheet, renderList,
}: {
  notice: ReturnType<typeof deviceScopeNotice>;
  listError: unknown;
  reloadList: IntegrationContext['reloadList'];
  detail: React.ReactElement | null;
  marketDetail: React.ReactNode;
  market: boolean;
  inlineDetail: boolean;
  closeSheet: () => void;
  renderList: () => React.ReactNode;
}) {
  if (!market && inlineDetail && detail) return <TooltipProvider delay={150}>{detail}</TooltipProvider>;

  return (
    <TooltipProvider delay={150}>
      {notice ? <DeviceScopeNoticeLine notice={notice} onRetry={reloadList} />
        : <RefreshFailed error={listError instanceof Error ? listError : null} onRetry={reloadList} />}
      {renderList()}
      {marketDetail}
      {!market && !inlineDetail && <Sheet open={!!detail} onOpenChange={(open) => !open && closeSheet()}>
        <SheetContent showCloseButton={false}>{detail}</SheetContent>
      </Sheet>}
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
