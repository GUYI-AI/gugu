import type { AgentProviderId } from '@gugu/session-plugins/agents';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import { useMutation, useMutationState } from '@tanstack/react-query';
import { messageForUser } from '@/lib/userFacingError';
import { productEventReporter } from '@/lib/diagnostics/productEvents';
import { refreshFailure, refreshTag, replicaAccount } from '@/lib/replica';
import { createElement, type ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type AgentInstallErrorPresentation,
  getAgentInstallErrorPresentation,
  getAgentUpdateErrorPresentation,
  pickLastInstallError,
  pickLastInstallSuccessAt,
  pickLastUpdateError,
} from '@renderer/features/settings/agents-page/agent-install';
import { InstallFailureDetails } from '@renderer/features/settings/agents-page/InstallFailureDetails';
import { toast } from '@renderer/lib/hooks/use-toast';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { useLibraryHost, type LibraryAgentsRpc } from '@renderer/features/library/library-host';
import { SUBSCRIPTIONS } from '@renderer/features/settings/subscriptions/subscription-queries';
import type {
  AgentInstallationStatus,
  AgentInstallError,
  AgentPayload,
  AgentUpdateError,
  AgentUninstallError,
  DependencyStatus,
  HostDependencySelection,
  Installation,
  InstallMethod,
  SelectedSource,
} from '@shared/core/agents/agent-payload';
import { useAgents } from './use-agents';
import { useHostMachine, useHostReplica } from './host-replica';
import { agentInstallationStatus, installSourceVersions, refreshAgentReadings } from './agent-replicas';

function opKey(op: 'install' | 'update' | 'uninstall', hostKey: string) {
  return ['agents', op, hostKey] as const;
}

export function useInstallSourceVersions(id: string, enabled: boolean) {
  return useHostReplica(installSourceVersions, enabled ? [id] : null);
}

/**
 * 安装/更新 RPC 的返回是一个 `Result`,不是 void —— 失败信息在 `error` 里。
 * 这两个别名让 mutation 不用 `unknown` + 强转,失败分支才能拿到类型化的 error。
 */
type AgentInstallResult =
  | { success: true; data: unknown }
  | { success: false; error: AgentInstallError };
type AgentUpdateResult =
  | { success: true; data: unknown }
  | { success: false; error: AgentUpdateError };
type AgentUninstallResult =
  | { success: true; data: unknown }
  | { success: false; error: AgentUninstallError };

type OpVars = { id: AgentProviderId; method?: InstallMethod; registry?: string };

// The running commands a composer can join, not a second installation reading or progress store.
const runningInstalls = new Map<string, Set<Promise<AgentInstallResult>>>();

/**
 * @@@task-fusion (#2802) — 当前正在安装的 agent 集合。
 *
 * 从全局 MutationCache 推导(而不是某个组件自己的 state),所以弹层关掉再打开、或换个入口
 * 看,「安装中…」都还在 —— 安装是个跨越 UI 生命周期的长操作。
 */
export function useInstallingAgents(): ReadonlySet<string> {
  const host = useLibraryHost();
  const pending = useMutationState({
    filters: { mutationKey: opKey('install', host.key), status: 'pending' },
    select: selectOpVars,
  });
  // useMutationState 每次渲染都返回新数组;用内容做 memo key,免得下游 useMemo 白churn。
  const ids = pending
    .map((v) => v?.id)
    .filter((id): id is AgentProviderId => !!id)
    .sort();
  const key = ids.join(',');
  return useMemo(() => new Set<string>(key ? key.split(',') : []), [key]);
}
const selectOpVars = (m: { state: { variables?: unknown } }) =>
  m.state.variables as OpVars | undefined;

/**
 * 正在装**或**正在更新的那几家(#6157)。
 *
 * 图标网格上那圈进度环画的是「咕咕正在为这一家下载东西」,而更新与安装在用户面上是同一件事
 * (spec:一家只有一种状态,安装中就是安装中)。❌ 只看安装那一路的话,点了更新的那一家在网格里
 * 看起来什么都没发生。
 */
export function useBusyInstallAgents(): ReadonlySet<string> {
  const host = useLibraryHost();
  const installing = useInstallingAgents();
  const updating = useMutationState({
    filters: { mutationKey: opKey('update', host.key), status: 'pending' },
    select: selectOpVars,
  });
  const updatingIds = updating
    .map((v) => v?.id)
    .filter((id): id is AgentProviderId => !!id)
    .sort();
  const key = [...installing].sort().concat(updatingIds).join(',');
  return useMemo(() => new Set<string>(key ? key.split(',') : []), [key]);
}

/** The notice key of one agent's install / update: its update notice, and the failure that takes that notice's place. */
export function agentOperationNoticeKey(id: string): string {
  return `agent-operation:${id}`;
}

/**
 * Each agent's last install or update failure on this host, until its next attempt — the same reading the agent's own
 * source list shows (`pickLastInstallError` / `pickLastUpdateError`), for the agents that have one.
 */
export function useAgentOperationFailures(): ReadonlyMap<string, AgentInstallErrorPresentation> {
  const host = useLibraryHost();
  const { translate } = useSessionMessages();
  const busy = useBusyInstallAgents();
  const installs = useMutationState({ filters: { mutationKey: opKey('install', host.key) }, select: selectOpState });
  const updates = useMutationState({ filters: { mutationKey: opKey('update', host.key) }, select: selectOpState });
  const failures = new Map<string, AgentInstallErrorPresentation>();
  for (const id of new Set([...installs, ...updates].flatMap((entry) => entry.vars ? [entry.vars.id] : []))) {
    // The later of the two attempts is the one that counts: an update that succeeded after a failed install is not failed.
    const lastInstall = Math.max(0, ...installs.filter((entry) => entry.vars?.id === id).map((entry) => entry.submittedAt));
    const lastUpdate = Math.max(0, ...updates.filter((entry) => entry.vars?.id === id).map((entry) => entry.submittedAt));
    const failure = lastInstall > lastUpdate
      ? pickLastInstallError(installs, id, busy.has(id), { translate })
      : pickLastUpdateError(updates, id, busy.has(id), { translate });
    if (failure) failures.set(id, failure);
  }
  return failures;
}

export function useUninstallingAgents(): ReadonlySet<string> {
  const host = useLibraryHost();
  const pending = useMutationState({
    filters: { mutationKey: opKey('uninstall', host.key), status: 'pending' },
    select: selectOpVars,
  });
  return new Set(pending.flatMap((operation) => operation ? [operation.id] : []));
}

/**
 * 连结果一起取出来的版本 —— 供「最近一次安装失败」用。
 *
 * 失败信息**不能**从宿主级 `installMutation.data` 读:那是整台机器上最近一次安装的结果,
 * 渲染到某个 agent 的卡片里就会把别的 agent 的报错顶上去。按 `variables.id` 过滤才对。
 */
const selectOpState = (m: {
  state: { variables?: unknown; data?: unknown; error?: unknown; submittedAt?: number };
}) => ({
  vars: m.state.variables as OpVars | undefined,
  data: m.state.data as AgentInstallResult | undefined,
  error: m.state.error as Error | null | undefined,
  submittedAt: m.state.submittedAt ?? 0,
});

/**
 * 订阅一次安装的实时读数。
 *
 * 为什么不塞进那条状态事件：状态答的是「装没装、什么版本」，一次安装只发几次；进度是
 * 每秒一条的流。混在一起会让状态缓存被高频事件反复作废（见 appEvents 里那条注释）。
 *
 * 安装一结束就清空 —— ❌ 不留着上一次的数字，否则下次点安装会先闪一下旧读数。
 */
function useInstallProgress(
  id: AgentProviderId,
  isRunning: boolean,
  agentsRpc: LibraryAgentsRpc,
): AgentInstallProgress | null {
  const [progress, setProgress] = useState<AgentInstallProgress | null>(null);

  useEffect(() => {
    if (!isRunning) {
      setProgress(null);
      return;
    }
    // 本机:主进程的进度事件;别的机器:那台机器经设备频道推回来的同一份读数(#6264)。
    const stop = agentsRpc.onInstallProgress((event: AgentInstallProgress) => {
      if (event.providerId !== id) return;
      setProgress(event);
    });
    return stop;
  }, [id, isRunning, agentsRpc]);

  return progress;
}

/**
 * 一家的安装实时读数,给图标网格上那圈环用(#6157)。
 *
 * `isRunning` 为假时**不订阅** —— 所以三十个图标里只有真在装的那几个挂着事件监听,
 * 而不是每个图标都去听一条每秒一条的流。
 */
export function useAgentInstallProgress(
  id: string,
  isRunning: boolean,
): AgentInstallProgress | null {
  const host = useLibraryHost();
  return useInstallProgress(id as AgentProviderId, isRunning, host.agents);
}

/**
 * Returns installation statuses for all agents on this machine, and provides
 * mutations for install, update, setUsedInstallation, refreshLatestVersion, and probeAll.
 *
 * Also subscribes to `agentInstallationStatusUpdatedChannel` to keep the cache
 * live-patched when the main process emits status changes.
 */
export function useAgentInstallationStatuses({ inline = false } = {}) {
  const host = useLibraryHost();
  const agentsRpc = host.agents;
  const { machine } = useHostMachine();
  // 装/更新的结果提示原本整条链都是硬编码英文,顶在中文界面上 —— owner 点名的就是这个。
  const { translate } = useSessionMessages();

  const agents = useAgents();
  const agentNameMap = useMemo(() => {
    const map = new Map<string, string>();
    if (agents.state === 'value') for (const a of agents.value) map.set(a.id, a.name);
    return map;
  }, [agents]);
  // A toast after the operation: the name when the list says it, the id otherwise (a toast has no slot to wait in).
  const nameOf = (id: string) => agentNameMap.get(id) ?? id;

  // #6264 资源库 / 会话 / 新建框在别的机器上:问那台机器;它离线时不问,手上有上次的就照旧画。
  const reading = useHostReplica(agentInstallationStatus, inline ? null : []);

  /**
   * 装完 / 卸完 / 重新检测之后,从安装状态派生的那一族读数一起重读。
   */
  const invalidate = (providerId?: string) => {
    // Auth/connection readings are the subscription replicas: re-read them on the host that completed the
    // operation, including when the library has since switched hosts.
    void refreshTag(SUBSCRIPTIONS, machine, providerId);
    return refreshAgentReadings(machine);
  };

  /**
   * @@@task-fusion (#2802) — 失败 toast 必须说清为什么。
   *
   * mutation 成功 ≠ 安装成功:RPC 正常返回一个 `Result`,安装本身可能是失败的。原本这里把
   * 类型化的 `error` 整个丢掉,只弹一句「Failed to install X」——owner 实遇,除了「失败了」
   * 什么都不知道(既不知道是没有安装命令、还是命令跑挂了、还是装完探测不到)。
   * 文案由 `getAgentInstallErrorPresentation` 按错误类型写,这里把它接上。
   */
  // Under the agent's operation key: where that agent's update notice is up, the notice shows the failure in place of it.
  const failureToast = (id: string, title: string, description: ReactNode) =>
    toast({ key: agentOperationNoticeKey(id), title, description, variant: 'destructive' });

  const diagnosticToastDescription = (presentation: AgentInstallErrorPresentation): ReactNode =>
    createElement(
      'div',
      { className: 'max-w-[min(32rem,calc(100vw-3rem))]' },
      createElement('p', { className: 'm-0 whitespace-pre-line break-words' }, presentation.message),
      createElement(InstallFailureDetails, { failure: presentation }),
    );

  const installMutation = useMutation<
    AgentInstallResult,
    Error,
    { id: AgentProviderId; method?: InstallMethod; registry?: string },
    { startedAt: number; tell: ReturnType<typeof productEventReporter> }
  >({
    mutationKey: opKey('install', host.key),
    mutationFn: ({ id, method, registry }) =>
      agentsRpc.install(id, method, registry) as Promise<AgentInstallResult>,
    onMutate: () => ({ startedAt: performance.now(), tell: productEventReporter() }),
    onSettled: (result, _error, { id }, started) => {
      if (machine !== null || !started) return;
      const reason = result?.success ? undefined : result?.error?.type ?? 'unknown';
      started.tell({ event: 'engine_install', engine: id, result: !reason ? 'ok' : reason === 'cancelled' ? 'cancelled' : 'failed',
        ...(reason && { reason }), duration_ms: performance.now() - started.startedAt });
    },
    onSuccess: (result, vars) => {
      invalidate(vars.id);
      if (inline) return;
      const name = nameOf(vars.id);
      if (result.success) {
        toast({ title: translate('agentsPage.installSucceeded', { name }) });
      } else {
        failureToast(
          vars.id,
          translate('agentsPage.installFailedTitle', { name }),
          diagnosticToastDescription(
            getAgentInstallErrorPresentation(result.error, { translate }),
          ),
        );
      }
    },
    onError: (error, vars) => {
      if (inline) return;
      failureToast(
        vars.id,
        translate('agentsPage.installFailedTitle', { name: nameOf(vars.id) }),
        error.message,
      );
    },
  });

  const updateMutation = useMutation<
    AgentUpdateResult,
    Error,
    { id: AgentProviderId; method?: InstallMethod; registry?: string }
  >({
    mutationKey: opKey('update', host.key),
    mutationFn: ({ id, method, registry }) =>
      agentsRpc.update(id, method, registry) as Promise<AgentUpdateResult>,
    onSuccess: async (result, vars) => {
      const refreshed = invalidate(vars.id);
      const name = nameOf(vars.id);
      if (result.success) {
        // Keep the operation pending until the target's displayed readings have caught up.
        await refreshed;
        try {
          // Also obtain a fresh status when the user closed the card or switched devices.
          const statuses = await agentInstallationStatus.fetch(machine);
          const status = statuses.find((entry) => entry.id === vars.id);
          const managed = status?.installations.find((entry) => entry.provenance.ours);
          if (managed?.updateAvailable) {
            const remaining = managed.latestVersion ? `${name} v${managed.latestVersion}` : name;
            toast({ title: translate('agentsPage.updateRemaining', { programs: remaining }) });
          } else if (managed?.version) {
            toast({ title: translate('agentsPage.updateSucceeded', { name, version: managed.version }) });
          } else {
            toast({ title: translate('agentsPage.updateUnverified', { name }) });
          }
        } catch (error) {
          failureToast(vars.id, translate('agentsPage.updateUnverified', { name }), messageForUser(error));
        }
      } else if (result.error.type === 'cancelled') {
        toast({ title: translate('agentsPage.updateCancelled') });
      } else {
        failureToast(
          vars.id,
          translate('agentsPage.updateFailedTitle', { name }),
          diagnosticToastDescription(
            getAgentUpdateErrorPresentation(result.error, { translate }),
          ),
        );
      }
    },
    onError: (error, vars) => {
      failureToast(
        vars.id,
        translate('agentsPage.updateFailedTitle', { name: nameOf(vars.id) }),
        error.message,
      );
    },
  });

  const uninstallMutation = useMutation<
    AgentUninstallResult,
    Error,
    { id: AgentProviderId; method?: InstallMethod }
  >({
    mutationKey: opKey('uninstall', host.key),
    mutationFn: ({ id, method }) =>
      agentsRpc.uninstall(id, method) as Promise<AgentUninstallResult>,
    onSuccess: (_result, vars) => void invalidate(vars.id),
  });

  const setUsedMutation = useMutation<
    void,
    Error,
    { id: string; selection: HostDependencySelection }
  >({
    mutationFn: ({ id, selection }) => agentsRpc.setUsedInstallation(id, selection),
    onSuccess: (_result, vars) => void invalidate(vars.id),
  });

  const refreshLatestMutation = useMutation<void, Error, string>({
    mutationFn: (id) => agentsRpc.refreshLatestVersion(id),
    onSuccess: (_result, id) => void invalidate(id),
  });

  const probeAllMutation = useMutation<void, Error, void>({
    mutationFn: async () => {
      await agentsRpc.probeAll();
    },
    onSuccess: () => void invalidate(),
  });

  const uninstallAsync = useCallback(async (vars: { id: AgentProviderId; method?: InstallMethod }) => {
    const result = await uninstallMutation.mutateAsync(vars);
    if (!result.success) {
      throw new Error('output' in result.error ? result.error.output : result.error.type);
    }
  }, [uninstallMutation.mutateAsync]);

  const mutateInstall = installMutation.mutateAsync;
  const installAsync: typeof mutateInstall = useCallback((vars, options) => {
    const key = JSON.stringify([replicaAccount().id, host.key, vars.id]);
    const running = runningInstalls.get(key) ?? new Set<Promise<AgentInstallResult>>();
    // A composer joins the first install on its selected device rather than starting a second one.
    const pending = inline ? running.values().next().value : undefined;
    if (pending) return pending;
    const operation = mutateInstall(vars, options).finally(() => {
      running.delete(operation);
      if (running.size === 0) runningInstalls.delete(key);
    });
    running.add(operation);
    runningInstalls.set(key, running);
    return operation;
  }, [host.key, inline, mutateInstall]);
  // Like mutate(), report failures through the mutation handlers; callers that need the result use installAsync.
  const install = useCallback((...args: Parameters<typeof installAsync>) => {
    void installAsync(...args).catch(() => {});
  }, [installAsync]);

  return {
    reading,
    install,
    installAsync,
    update: updateMutation.mutate,
    updateAsync: updateMutation.mutateAsync,
    uninstall: uninstallMutation.mutate,
    uninstallAsync,
    setUsedInstallation: setUsedMutation.mutate,
    refreshLatestVersion: refreshLatestMutation.mutate,
    probeAll: probeAllMutation.mutate,
    isInstalling: installMutation.isPending,
    isUpdating: updateMutation.isPending,
    isUninstalling: uninstallMutation.isPending,
    installingMethod: installMutation.isPending ? installMutation.variables.method : undefined,
    installingRegistry: installMutation.isPending ? installMutation.variables.registry : undefined,
    updatingMethod: updateMutation.isPending ? updateMutation.variables.method : undefined,
    uninstallingMethod: uninstallMutation.isPending
      ? uninstallMutation.variables.method
      : undefined,
  };
}

/**
 * View-model type for a single agent's installation state. Consumed by the
 * install cards as the single source of truth (`vm`).
 */
export type HostDependencyInstallation = {
  /** The raw status DTO for this agent from the host probe, or null before the first probe. */
  data: AgentInstallationStatus | null;
  installations: Installation[];
  /** The authoritative source (persisted override or auto). */
  used: SelectedSource | undefined;
  /**
   * 这次安装的实时读数；没有在装、或这一拍还没有读数时是 null。
   * ⚠️ `bytesTotal` 缺席 = 这次量不出分母，界面**只能**显示已完成量与速度，
   * ❌ 不许自己凑一个百分比（product spec）。
   */
  installProgress: AgentInstallProgress | null;
  /** 中止正在跑的那次安装。没有在跑时解析成 false。 */
  cancelInstall: () => Promise<boolean>;
  /** Dependency status — 'available', 'missing', 'outdated', etc. (not the query status). */
  status: DependencyStatus;
  /** True while an install mutation is in flight for this host. */
  isInstalling: boolean;
  /** True while an update mutation is in flight for this host. */
  isUpdating: boolean;
  /** True while an uninstall mutation is in flight for this host. */
  isUninstalling: boolean;
  /**
   * 这个 agent 最近一次安装失败的说法;正在装、或最近一次是成功时为 null。
   *
   * toast 转瞬即逝:用户读完它、去改装法或换个镜像源时,那句话已经没了 —— 而他要改的正是报错
   * 说的那件事。安装表单要能就地留着它。#4271
   */
  lastInstallError: AgentInstallErrorPresentation | null;
  /** 最近一次更新失败的说法(本次会话内),正在更新时为 null。 */
  lastUpdateError: AgentInstallErrorPresentation | null;
  /** 最近一次成功安装的发起时刻(本次会话内),没有则 null。供「刚装好」用。 */
  lastInstallSucceededAt: number | null;
  /** The statuses could not be read, or their re-read failed over what is drawn: said with `refresh`. */
  statusFailure: Error | null;
  /** The install method currently being installed, if any. */
  installingMethod: InstallMethod | undefined;
  /** The concrete registry currently being installed, if any. */
  installingRegistry: string | undefined;
  /** The install method currently being updated, if any. */
  updatingMethod: InstallMethod | undefined;
  /** The install method currently being uninstalled, if any. */
  uninstallingMethod: InstallMethod | undefined;
  /** Resolves true when the install succeeded; a failure is reported by the operation itself. */
  install(method: InstallMethod, registry?: string): Promise<boolean>;
  update(method?: InstallMethod, registry?: string): Promise<void>;
  uninstall(method?: InstallMethod): Promise<void>;
  setUsed(selection: HostDependencySelection): Promise<void>;
  refresh(): Promise<void>;
  fetchLatestVersion(): Promise<void>;
  probeOverride(selection: { path?: string; cli?: string }): Promise<Installation | null>;
};

/**
 * Returns the installation status and full per-agent view-model for a single
 * agent. `agentPayload` (optional) hydrates a synthetic installation before the
 * first probe completes so the UI can render immediately.
 */
export function useAgentInstallationStatus(
  id: string,
  agentPayload?: AgentPayload,
): HostDependencyInstallation {
  const { translate } = useSessionMessages();
  const host = useLibraryHost();
  const {
    reading: statusesReading,
    installAsync,
    update: updateMutate,
    uninstallAsync,
    setUsedInstallation,
    refreshLatestVersion,
    probeAll,
  } = useAgentInstallationStatuses();

  // Derive per-agent pending state from the global MutationCache so it
  // survives the sheet being closed and reopened while the operation runs.
  const pendingInstalls = useMutationState({
    filters: { mutationKey: opKey('install', host.key), status: 'pending' },
    select: selectOpVars,
  });
  const installVar = pendingInstalls.find((v) => v?.id === id);
  const isInstalling = !!installVar;
  const installingMethod = installVar?.method;
  const installingRegistry = installVar?.registry;

  const pendingUpdates = useMutationState({
    filters: { mutationKey: opKey('update', host.key), status: 'pending' },
    select: selectOpVars,
  });
  const updateVar = pendingUpdates.find((v) => v?.id === id);
  const isUpdating = !!updateVar;
  const installProgress = useInstallProgress(id as AgentProviderId, isInstalling || isUpdating, host.agents);
  const updatingMethod = updateVar?.method;

  const pendingUninstalls = useMutationState({
    filters: { mutationKey: opKey('uninstall', host.key), status: 'pending' },
    select: selectOpVars,
  });
  const uninstallVar = pendingUninstalls.find((v) => v?.id === id);
  const isUninstalling = !!uninstallVar;
  const uninstallingMethod = uninstallVar?.method;

  // Not read yet (or not readable): the library row's own view of this agent stands in (`agentPayload`) until it is.
  const statusEntry = statusesReading.state === 'value' ? statusesReading.value.find((s) => s.id === id) ?? null : null;

  const installations = useMemo<Installation[]>(() => {
    if (statusEntry) return statusEntry.installations;
    if (!agentPayload) return [];
    // Synthetic installation before the first probe completes
    const syntheticPath = agentPayload.command;
    return [
      {
        id: syntheticPath ?? 'auto',
        realpath: syntheticPath ?? 'auto',
        pathEntry: syntheticPath,
        isActive: true,
        manageable: false,
        provenance: { kind: 'unknown', confidence: 'inferred' } as const,
        status: agentPayload.status,
        version: agentPayload.version,
        latestVersion: agentPayload.latestVersion,
        updateAvailable: agentPayload.updateAvailable,
      },
    ];
  }, [statusEntry, agentPayload]);

  // 最近一次安装失败,按**这个 agent** 取。挑选口径在 `pickLastInstallError`(带测试),
  // 这里只负责把缓存喂进去。
  const settledInstalls = useMutationState({
    filters: { mutationKey: opKey('install', host.key) },
    select: selectOpState,
  });
  const errorContext = { translate };
  const lastInstallError = pickLastInstallError(settledInstalls, id, isInstalling, errorContext);
  const lastInstallSucceededAt = pickLastInstallSuccessAt(settledInstalls, id);
  // 更新失败与安装失败同一条路子(#6101):留在卡里,❌ 不只活 6 秒。
  const settledUpdates = useMutationState({
    filters: { mutationKey: opKey('update', host.key) },
    select: selectOpState,
  });
  const lastUpdateError = pickLastUpdateError(settledUpdates, id, isUpdating, errorContext);

  const used: SelectedSource | undefined = statusEntry?.used ?? agentPayload?.used;
  const status: DependencyStatus = statusEntry?.status ?? agentPayload?.status ?? 'missing';

  const install = useCallback(
    (method: InstallMethod, registry?: string) =>
      installAsync({ id: id as AgentProviderId, method, registry }).then((result) => result.success, () => false),
    [installAsync, id],
  );

  const update = useCallback(
    (method?: InstallMethod, registry?: string) =>
      new Promise<void>((resolve) => {
        updateMutate(
          { id: id as AgentProviderId, method, registry },
          { onSettled: () => resolve() },
        );
      }),
    [updateMutate, id],
  );

  const uninstall = useCallback(
    (method?: InstallMethod) => uninstallAsync({ id: id as AgentProviderId, method }),
    [uninstallAsync, id],
  );

  const setUsed = useCallback(
    (selection: HostDependencySelection) =>
      new Promise<void>((resolve) => {
        setUsedInstallation({ id, selection }, { onSettled: () => resolve() });
      }),
    [setUsedInstallation, id],
  );

  /**
   * 中止正在跑的那次安装。
   *
   * 走独立 RPC 而不是取消这条 mutation：真正要停的是**主进程里那条安装命令**，
   * 而 react-query 的取消只会让渲染层不再等结果 —— 命令照跑，用户按了没用。
   */
  const cancelInstall = useCallback(() => host.agents.cancelInstall(id), [host.agents, id]);

  const refresh = useCallback(
    () =>
      new Promise<void>((resolve) => {
        probeAll(undefined, { onSettled: () => resolve() });
      }),
    [probeAll],
  );

  const fetchLatestVersion = useCallback(
    () =>
      new Promise<void>((resolve, reject) => {
        refreshLatestVersion(id, { onSuccess: () => resolve(), onError: reject });
      }),
    [refreshLatestVersion, id],
  );

  const probeOverride = useCallback(
    (selection: { path?: string; cli?: string }) => host.agents.probeOverride(id, selection),
    [host.agents, id],
  );

  return {
    data: statusEntry,
    installations,
    used,
    status,
    isInstalling,
    installProgress,
    cancelInstall,
    isUpdating,
    isUninstalling,
    lastInstallError,
    lastUpdateError,
    lastInstallSucceededAt,
    statusFailure: refreshFailure(statusesReading),
    installingMethod,
    installingRegistry,
    updatingMethod,
    uninstallingMethod,
    install,
    update,
    uninstall,
    setUsed,
    refresh,
    fetchLatestVersion,
    probeOverride,
  };
}
