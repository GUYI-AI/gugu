import { useConnectionReadNotice } from '@/lib/useConnectionReadNotice';
import { ownerConnectionMetadataView } from '@/components/connections/owner-connection-metadata';
import { builtinConnectionCatalog } from '@/components/connections/builtin-connection-catalog';
import type { ConnectionMetadataSnapshot } from '@/lib/connection-metadata';
import { configuredConnections, CONNECTIONS_ON_HOST, integrationsCatalog, integrationStatuses, useOwnerConnectionsReading, watchConnectionChanges } from '@/components/connections/connection-replicas';
import { EMPTY_INTEGRATION_SUMMARIES,useConnectionSummaries } from '@/components/connections/useConnectionSummaries';
import { isConnectionReadRetryable } from '@gugu/core/cloud/connectionRead';
import { refreshFailure, refreshTag, useReplica } from '@/lib/replica';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { keepLibraryHost, useLibraryHost, type LibraryHost, type LibraryIntegrationsRpc } from '@renderer/features/library/library-host';
import { registerIssueMentionIcons } from '@renderer/lib/chat/chat-mention-provider';
import type { rpc } from '@renderer/lib/ipc';
import type { ConnectionStatus } from '@shared/issue-providers';
import {
  getSessionLocaleSnapshot,
  subscribeSessionLocale,
  translateSessionMessage,
} from '@renderer/localization/locale-store';
import { integrationErrorText } from './integration-display';
import { prepareThenStartCliLogin } from './cli-tool-prepare';
import type { IntegrationFormInput } from './types';
import { supportedCliIntegrations } from '@shared/integration-cli-platform';
import { useCapability } from '@/lib/installationCapabilities';

export type IntegrationMetadata = Awaited<ReturnType<typeof rpc.integrations.list>>[number] & { metadataOnly?: true; summaryNameMissing?: boolean; catalogVersion?: string };
export type CliLoginStartResult = Awaited<ReturnType<typeof rpc.integrations.cliLoginStart>>;
type CliLoginWaitResult = Awaited<ReturnType<typeof rpc.integrations.cliLoginWait>>;

type ConnectionStatusByIntegration = Partial<Record<string, ConnectionStatus>>;

type ConnectionMutationResult = { success: true } | { success: false; error: string };
type RawConnectionMutationResult = { success: boolean; error?: string; errorType?: ConnectionStatus['errorType'] };

type IntegrationsContextValue = {
  integrations: IntegrationMetadata[] | null;
  connectionOperations: ConnectionMetadataSnapshot['application'] | null;
  integrationById: Partial<Record<string, IntegrationMetadata>>;
  connectionStatus: ConnectionStatusByIntegration | null;
  connectionCheckError: unknown;
  configuredConnectionsError: unknown;
  configuredConnections: Partial<Record<string, boolean>> | null;
  isCheckingConfiguredConnections: boolean;
  isCheckingConnections: boolean;
  reloadConnections: () => void;
  connectIntegration: (
    integrationId: string,
    input: IntegrationFormInput,
    /** #7240「编辑凭据」:改哪个已存账号(留空的授权码沿用存着的)。 */
    editAccountId?: string
  ) => Promise<ConnectionMutationResult>;
  /** `accountId`(#7240):多账号里只断开这一个;不给 = 整家断开。 */
  disconnectIntegration: (integrationId: string, accountId?: string) => Promise<ConnectionMutationResult>;
  /** Browser authorization (`mcp-oauth`); settles when the user approves, denies or cancels. */
  authorizeIntegration: (integrationId: string) => Promise<ConnectionMutationResult>;
  cancelIntegrationAuthorization: (integrationId: string) => void;
  /** #7210 官方命令行:装工具、起它自带的登录,回给人看的授权链接 / 二维码。 */
  startCliLogin: (integrationId: string) => Promise<CliLoginStartResult>;
  /** 等那次登录落定;每问最多二十来秒,`pending` 就再问。落定后刷新连接状态。 */
  waitCliLogin: (integrationId: string) => Promise<CliLoginWaitResult>;
  readCliProgress?: (integrationId: string) => ReturnType<typeof rpc.integrations.cliLoginProgress>;
  isIntegrationMutating: (integrationId: string) => boolean;
  /** 读清单的错误与有没有读到(资源库看别的机器时,页面据此说那台机器怎么了)。 */
  listError: unknown;
  hasList: boolean;
  reloadList: () => Promise<boolean>;
};

const IntegrationsContext = createContext<IntegrationsContextValue | null>(null);

function useIntegrationReadings(host: LibraryHost) {
  const metadata = host.connectionMetadata;
  const ownerMode = !!host.connectionMetadataExpected;
  // 那台机器离线就不问(问不到,只会挂满超时)。
  const enabled = ownerMode ? !!metadata || !!host.connectionMetadataError : host.remote?.online !== false;
  // 插件的中英两份由那台机器的主进程按这台桌面的界面语言解析成字符串;换语言重取。
  const locale = useSyncExternalStore(subscribeSessionLocale, () => getSessionLocaleSnapshot().resolvedLocale);
  // Owner mode: one snapshot (the owner's connections) is the whole answer.
  // Platform-held credentials follow the installation's answer: re-derived when it arrives.
  const cloudComputer = useCapability('cloud_computer');
  const ownerReading = useOwnerConnectionsReading(ownerMode ? metadata : undefined);
  useConnectionReadNotice(`snapshot:${host.key}`, ownerReading.state === 'value', ownerMode && ownerReading.state === 'error' ? Infinity : 0);
  const ownerView = useMemo(() => ownerReading.state === 'value' ? ownerConnectionMetadataView(ownerReading.value, locale, cloudComputer) : null, [ownerReading, locale, cloudComputer]);
  const hostKey = ownerMode ? null : host.key;
  const listReading = useReplica(integrationsCatalog, hostKey ? [hostKey, locale] : null, { read: enabled });
  const statusReading = useReplica(integrationStatuses, hostKey ? [hostKey] : null, { read: enabled });
  const configuredReading = useReplica(configuredConnections, hostKey ? [hostKey] : null, { read: enabled });

  const listData: IntegrationMetadata[] | null = ownerMode ? ownerView?.items ?? builtinConnectionCatalog(locale, cloudComputer)
    : listReading.state === 'value' ? listReading.value : null;
  const summaries = useConnectionSummaries(metadata, listData ?? EMPTY_INTEGRATION_SUMMARIES, locale);
  // Includes cached/generated metadata and the first render. A saved row or
  // an older host publication must not restore an unsupported setup entry.
  const integrations = useMemo(() => listData === null ? null : supportedCliIntegrations(summaries, host.executionHost), [listData, summaries, host.executionHost]);

  const remote = !!host.remote;
  useEffect(() => {
    // @issue 的图标是聊天里用的,聊天只跟本机那一份走。
    if (!remote && integrations) registerIssueMentionIcons(integrations);
  }, [integrations, remote]);

  const integrationById = useMemo(
    () => Object.fromEntries((integrations ?? []).map((integration) => [integration.id, integration])),
    [integrations],
  );
  return { metadata, integrations, integrationById, hasList: listData !== null, ...connectionStates() };

  function connectionStates() {
    const statusData = ownerMode ? ownerView?.statuses ?? null : statusReading.state === 'value' ? statusReading.value : null;
    const configuredData = ownerMode ? ownerView?.configured ?? null : configuredReading.state === 'value' ? configuredReading.value : null;
    const connectionReadError = refreshFailure(ownerMode ? ownerReading : statusReading);
    const configuredConnectionsError = refreshFailure(ownerMode ? ownerReading : configuredReading);

    return {
      connectionOperations: ownerReading.state === 'value' ? ownerReading.value.application : null,
      connectionStatus: statusData,
      connectionCheckError: displayConnectionReadError(ownerMode, statusData, connectionReadError),
      configuredConnectionsError: displayConnectionReadError(ownerMode, configuredData, configuredConnectionsError),
      configuredConnections: configuredData,
      // Checking = a read on its way or due: ❌ for a host not asked now (offline), whose answer never comes.
      isCheckingConfiguredConnections: configuredData === null && !configuredConnectionsError && (ownerMode || enabled),
      isCheckingConnections: statusData === null && !connectionReadError && (ownerMode || enabled),
      listError: ownerMode ? null : refreshFailure(listReading),
    };
  }
}

function displayConnectionReadError(ownerMode: boolean, data: unknown, error: unknown): unknown {
  return ownerMode && data !== null && isConnectionReadRetryable(error) ? null : error;
}

function useIntegrationMutationTracker() {
  const [mutatingIntegrationIds, setMutatingIntegrationIds] = useState(() => new Set<string>());

  const setIntegrationMutating = useCallback((integrationId: string, isMutating: boolean) => {
    setMutatingIntegrationIds((current) => {
      if (current.has(integrationId) === isMutating) return current;

      const next = new Set(current);
      if (isMutating) next.add(integrationId);
      else next.delete(integrationId);
      return next;
    });
  }, []);

  const isIntegrationMutating = useCallback(
    (integrationId: string) => mutatingIntegrationIds.has(integrationId),
    [mutatingIntegrationIds]
  );

  return { setIntegrationMutating, isIntegrationMutating };
}

function useIntegrationActions(
  api: LibraryIntegrationsRpc,
  integrations: IntegrationMetadata[] | null,
  setIntegrationMutating: (integrationId: string, isMutating: boolean) => void,
  invalidateStatuses: () => void,
) {
  const runConnectionMutation = useCallback(
    async (
      integrationId: string,
      mutation: () => Promise<RawConnectionMutationResult>,
      fallbackError: string,
    ): Promise<ConnectionMutationResult> => {
      setIntegrationMutating(integrationId, true);
      try {
        const result = await mutation();
        if (!result.success) {
          const name = integrations?.find((integration) => integration.id === integrationId)?.name ?? integrationId;
          return { success: false, error: integrationErrorText(translateSessionMessage, name, result) || fallbackError };
        }
        return { success: true };
      } finally {
        setIntegrationMutating(integrationId, false);
        invalidateStatuses();
      }
    },
    [integrations, invalidateStatuses, setIntegrationMutating]
  );

  const mutations = useMemo(() => ({
    connectIntegration: (id: string, input: IntegrationFormInput, editAccountId?: string) =>
      runConnectionMutation(id, () => api.connect(id, input, editAccountId), 'Failed to connect.'),
    disconnectIntegration: (id: string, accountId?: string) =>
      runConnectionMutation(id, () => api.disconnect(id, accountId), 'Failed to disconnect.'),
    authorizeIntegration: (id: string) => runConnectionMutation(id, () => api.authorize(id), 'Failed to authorize.'),
  }), [runConnectionMutation, api]);

  // 每次起命令行连接领一个号;取消就作废,还在等工具装好的那一圈不再起登录。
  const cliGenerations = useRef(new Map<string, number>());
  const cancelIntegrationAuthorization = useCallback(
    (integrationId: string) => {
      cliGenerations.current.set(integrationId, (cliGenerations.current.get(integrationId) ?? 0) + 1);
      void api.cancelAuthorization(integrationId);
    },
    [api]
  );

  const startCliLogin = useCallback(
    async (integrationId: string) => {
      setIntegrationMutating(integrationId, true);
      try {
        const generation = (cliGenerations.current.get(integrationId) ?? 0) + 1;
        cliGenerations.current.set(integrationId, generation);
        const result = await prepareThenStartCliLogin(api, integrationId, {
          cancelled: () => cliGenerations.current.get(integrationId) !== generation,
          timeoutError: () => new Error(translateSessionMessage('integrations.cliPrepareTimedOut')),
        });
        if (!result) return { success: false as const, error: 'This connection attempt was cancelled.', cancelled: true as const };
        if (result.success && 'connected' in result) invalidateStatuses();
        return result;
      } finally {
        setIntegrationMutating(integrationId, false);
      }
    },
    [api, invalidateStatuses, setIntegrationMutating]
  );

  const waitCliLogin = useCallback(
    async (integrationId: string) => {
      const result = await api.cliLoginWait(integrationId);
      if (result.status !== 'pending') invalidateStatuses();
      return result;
    },
    [api, invalidateStatuses]
  );

  const readCliProgress = useCallback((integrationId: string) => api.cliLoginProgress(integrationId), [api]);

  return {
    ...mutations, cancelIntegrationAuthorization, startCliLogin, waitCliLogin, readCliProgress,
  };
}

/**
 * 集成是**这台机器上**连的(凭据存在这台机器的库里,#6264 整个资源库都分机器)。应用根上那一份问本机
 * (聊天里的 @issue 用它);资源库选了别的机器时,资源库里另挂一份,问的是那台机器(`useLibraryHost`)。
 * 缓存键带机器,两份互不覆盖。
 */
export function IntegrationsProvider({ children }: { children: React.ReactNode }) {
  const host = keepLibraryHost(useLibraryHost());
  useEffect(() => watchConnectionChanges(), []);
  const { setIntegrationMutating, isIntegrationMutating } = useIntegrationMutationTracker();
  const { metadata, ...readings } = useIntegrationReadings(host);

  const invalidateStatuses = useCallback(() => {
    // A completed authorization invalidates both the file snapshot and all visible consumers.
    // The host's subsequent publication uses the same event when authorization finishes elsewhere.
    metadata?.invalidate();
    void refreshTag(CONNECTIONS_ON_HOST, host.key);
  }, [host.key, metadata]);

  const actions = useIntegrationActions(host.integrations, readings.integrations, setIntegrationMutating, invalidateStatuses);

  return (
    <IntegrationsContext.Provider
      value={{
        ...readings,
        ...actions,
        isIntegrationMutating,
        reloadConnections: invalidateStatuses,
        reloadList: async () => {
          await integrationsCatalog.refresh(host.key);
          return !refreshFailure(integrationsCatalog.peek(host.key, getSessionLocaleSnapshot().resolvedLocale));
        },
      }}
    >
      {children}
    </IntegrationsContext.Provider>
  );
}

export function useIntegrationsContext() {
  const ctx = useContext(IntegrationsContext);
  if (!ctx) throw new Error('useIntegrationsContext must be used inside IntegrationsProvider');
  return ctx;
}
