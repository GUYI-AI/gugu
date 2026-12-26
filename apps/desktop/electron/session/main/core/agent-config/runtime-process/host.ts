import { ownAccounts } from '@gugu/core/region';
import {
  agentConfigContract,
  agentConfigRuntimeContract,
  type AgentConfigContract,
  type AgentConfigRuntimeContract,
} from '@gugu/session-core/workspace-server';
import {
  exposeWireToWindows,
  forwardController,
  withValidation,
  type ContractClient,
} from '@gugu/session-wire/api';
import { agentConfigListSchema } from '@gugu/session-core/workspace-server/agent-config';
import { ReplicaState } from '@gugu/session-wire';
import { lazyWorker, type WorkerHandle } from '@gugu/session-wire/worker';
import { join } from 'node:path';
import { app } from 'electron';
import { toPlatform } from '@gugu/session-core/deps/runtime';
import { getHostIpc } from '@main/lib/host-ipc';
import { log } from '@main/lib/logger';
import { buildHostDependencyLedgerSnapshot } from '@main/core/dependencies/host-dependency-ledger';
import { ensureAgentDependenciesProbed, localDependencyManager } from '@main/core/dependencies/dependency-managers';
import { hostDependencyStore } from '@main/core/dependencies/host-dependency-store';
import { appScope } from '@main/app/app-scope';
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context';
import { listPlugins } from '@main/core/agents/plugin-registry';
import { desktopWorkerPath } from '@main/worker-manifest';
import { harnessWorkerHost } from '@main/harness-worker-host';
import { connectionProbeProxyEnv } from '@main/core/agents/connection-endpoint-env';
import { withLoopbackNoProxy } from '@gugu/session-core/agents/agent-env';
import { err, ok, type Result } from '@gugu/session-shared';
import type { AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import type { AgentConfigAuthError } from '@gugu/session-core/workspace-server';
import { beginCodexAccountLogin, cancelCodexAccountLogin, canonicalCodexConnectionId, claudeConnectionSignedOut, codexPlanAsReported, completeCodexAccountLogin, recordCodexReportedPlan, createHarnessConnection, isCodexAccountDraft, renameHarnessConnection, harnessHasConnections, harnessLoginConnectionId, listHarnessConnections, removeHarnessConnection, selectHarnessConnection, sessionHarnessConnectionId } from '@main/core/agents/harness-connections';
import { detectCustomModelProtocols, listCustomModels, lookupCustomModelEfforts, saveCustomModel, removeCustomModel, testCustomModel } from '@main/core/agents/custom-models';
import { scanAgentHomes, importHarnessHome, diffHarnessHome, reimportHarnessHome } from '@main/core/agents/agent-homes';
import { connectionFailure } from '@main/core/sessions/subscription-sessions-busy';

const AGENT_CONFIG_WIRE_CHANNEL = 'agent-config-wire';

const agentConfigRuntimeScope = appScope.child('agent-config-runtime-host');
const agentConfigWorker = lazyWorker(
  () => ({
    name: 'agent-config',
    contract: agentConfigRuntimeContract,
    entry: desktopWorkerPath('agent-config'),
    host: harnessWorkerHost,
    scope: agentConfigRuntimeScope,
    // #6264「登录已失效」标记按「这台机器 × 这家的配置家」记(见 session-runtime auth-expiry-file.ts):
    // 咕咕 server 上放在几个账号共用的数据根(同机账号共用 claude 那份登录,A 发现过期 B 也看得到);
    // 桌面上一台机器一份数据目录,仍放那里。
    // 回环免代理:登录、认证、额度探针都经 composeAgentSpawnEnv;只有 `which` / `--version` 这类宿主依赖探针
    // 直接继承这个 worker 的环境,同一条规矩也在这里用上。
    env: withLoopbackNoProxy({
      ...process.env,
      // The worker cannot read the host's login-shell snapshot. Resolve proxy values here, with the same
      // shell/process/system-proxy precedence as the agents it configures (#6892: harness login and model-list
      // probes run in this worker and reach the internet).
      ...connectionProbeProxyEnv(),
      GUGU_AGENT_AUTH_EXPIRY_FILE: join(
        process.env.GUGU_SERVER_MODE === '1' && process.env.GUGU_SERVER_HOME ? process.env.GUGU_SERVER_HOME : app.getPath('userData'),
        'agent-auth-expiry.json'
      ),
    }),
  }),
  {
    onSpawned: (handle) => {
      wireHostDependencyLedger(handle);
    },
  }
);

/**
 * 把这台机器那**一本账**推给 worker,并在它变的时候再推(#6101)。
 *
 * worker 够不到主进程的 KV。没有这条推送时它只能自己探,于是同一台机器上同一家有两套读数:
 * 主进程知道用户选了哪一份、哪一份是咕咕装的,worker 那边 `ours` 恒 false、看不见用户的选择。
 * 与 `withHostResolvedCli` 同一条路子(#5683):**知道答案的那一侧算好了递过去**。
 *
 * 推失败只记一行、不抛:worker 是懒起的,推送失败时它仍然能跑,只是那一刻答的是 PATH 赢家 ——
 * 而下一次账变动会再推一次。❌ 不静默:失败没有日志正是 #6101 第四条要治的东西。
 */
function wireHostDependencyLedger(handle: AgentConfigRuntimeHandle): void {
  const platform = toPlatform(process.platform);
  let pendingReason: string | null = null;
  let pushing = false;
  const push = async (reason: string): Promise<void> => {
    pendingReason = reason;
    if (pushing) return;
    pushing = true;
    try {
      while (pendingReason) {
        const currentReason = pendingReason;
        pendingReason = null;
        try {
          const snapshot = await hostDependencyInventory(platform);
          // Status events produced by the owner’s inventory share its completed result.
          if (pendingReason) continue;
          const result = await handle.client.syncHostDependencyLedger(snapshot);
          if (!result.success) {
            log.warn('[AgentConfigRuntimeHost] worker rejected the host-dependency ledger', { reason: currentReason, error: result.error });
          }
        } catch (error) {
          log.warn('[AgentConfigRuntimeHost] failed to push the host-dependency ledger', { reason: currentReason, error: String(error) });
        }
      }
    } finally { pushing = false; }
  };

  agentConfigRuntimeScope.add(localDependencyManager.onStatusUpdated.subscribe(({ id }) => {
    void push(`reading-changed:${id}`);
  }));
  void push('worker-spawned');
  agentConfigRuntimeScope.add(handle.onRestarted(() => void push('worker-restarted')));
  agentConfigRuntimeScope.add(
    hostDependencyStore.onChanged.subscribe(({ hostId, depId }) => {
      // 远端那本账与 worker 无关:worker 只对这台机器答话。
      if (hostId !== 'local') return;
      void push(`ledger-changed:${depId}`);
    })
  );
}

async function hostDependencyInventory(platform = toPlatform(process.platform)) {
  await ensureAgentDependenciesProbed(localDependencyManager);
  const snapshot = await buildHostDependencyLedgerSnapshot(platform);
  const readings = new Map([...localDependencyManager.getAll().values()]
    .filter((state) => state.category === 'agent').map((state) => [state.id, state]));
  for (const entry of snapshot.entries) {
    if (entry.probeError) readings.set(entry.id, {
      id: entry.id, category: 'agent', status: 'error', path: null, version: null,
      checkedAt: Date.now(), error: entry.probeError,
    });
  }
  return { ...snapshot, readings: [...readings.values()] };
}

type AgentConfigRuntimeHandle = WorkerHandle<AgentConfigRuntimeContract>;
type AgentConfigRuntimeClient = ContractClient<AgentConfigContract>;

let rendererWireDispose: (() => void) | null = null;
const codexDraftStarts = new Map<string, Promise<unknown>>();

export async function initializeAgentConfigRuntimeProcess(): Promise<AgentConfigRuntimeHandle> {
  rendererWireDispose ??= exposeRendererWire();
  return agentConfigWorker.get();
}

async function getAgentConfigRuntimeHandle(): Promise<AgentConfigRuntimeHandle> {
  return initializeAgentConfigRuntimeProcess();
}

export async function getAgentConfigRuntimeClient(): Promise<AgentConfigRuntimeClient> {
  return withHostResolvedCli((await getAgentConfigRuntimeHandle()).client);
}

/**
 * Model menus name the Codex plan from the last usage answer, and opening one asks for none. So the current account's
 * usage is read when it becomes the one they show: at start and when the selection moves. The runtime's reuse window
 * and request de-duplication apply, so Settings opened right after asks no second time.
 */
export function readCurrentCodexUsage(runtime?: AgentConfigRuntimeClient): void {
  void Promise.resolve(runtime ?? getAgentConfigRuntimeClient())
    .then((client) => client.readSubscriptionUsage({ providerId: 'codex' }))
    .then((result) => {
      if (!result.success) log.warn('Could not read the current Codex account usage', { error: result.error });
    })
    .catch((error: unknown) => log.warn('Could not read the current Codex account usage', { error: String(error) }));
}

/** Read the worker's published status without launching an auth probe. */
export async function readPublishedAgentConfig(providerId: string) {
  const client = await getAgentConfigRuntimeClient();
  const agents = new ReplicaState(client.agents.state(undefined, 'list'), { schema: agentConfigListSchema });
  try {
    await agents.ready;
    return agents.current()[providerId];
  } finally {
    agents.dispose();
  }
}

/** The account row's sign-in reading (the CLI and config root a session runs); `null` when the worker cannot read it. */
export async function readAgentAuthStatus(providerId: string, connectionId?: string): Promise<AgentAuthStatus | null> {
  const result = await (await getAgentConfigRuntimeClient()).refreshAuthStatus({ providerId, connectionId });
  return result.success ? result.data : null;
}

/**
 * #6264 会话被鉴权拒了 / 之后又成功了 —— 改这台机器上这家的「登录已失效」标记。
 * 私有合同里的两条,renderer 够不到(它只该读,不该写)。每一轮成功都会来一次撤销,没标着时 worker 那边是空操作。
 *
 * 标之前先读一次这家自己的登录态:它说没登录(从没登上 / 退出了)⇒ 这一轮被拒是因为根本没有登录,
 * 不是登录失效了,❌ 标上(10-07 mac1:没 key 的 MiMo 一轮被拒,重启后模型清单写「MiMo Code 登录已失效」)。
 */
export async function markAgentAuthExpired(providerId: string, sessionId?: string): Promise<void> {
  const connectionId = await sessionHarnessConnectionId(sessionId);
  if (sessionId && !connectionId) return;
  const client = await getAgentConfigRuntimeClient();
  const reading = await client.refreshAuthStatus({ providerId, connectionId });
  if (reading.success && reading.data.kind === 'unauthenticated' && reading.data.reason !== 'expired') {
    // The conversation reads the agent's sign-in, not one connection's: it says "not signed in" from this same reading.
    if (connectionId) await client.refreshAuthStatus({ providerId });
    return;
  }
  // #1163 凭据是**用户自己递进来的**(API key / 中转令牌)时更没有「登录」可续:被拒的是他手上那把钥匙
  // (或它指的那台服务),不是这家的账号登录。❌ 标上 —— 标了的后果不只是措辞:界面把唯一动作换成
  // 「重新登录」(一条他根本没有的路),他自家的模型清单也一起被顶掉(见 renderer 的 `withAuthExpiry`)。
  // 那一轮被拒这件事由会话自己说。
  if (reading.success && reading.data.kind === 'authenticated' && reading.data.credentialKind === 'api-key') return;
  const handle = await getAgentConfigRuntimeHandle();
  const result = await handle.client.markAuthExpired({ providerId, connectionId });
  if (!result.success) throw new Error(`markAuthExpired: ${JSON.stringify(result.error)}`);
  if (providerId === 'codex' && connectionId) {
    const { clearCodexSubscriptionModelCatalog } = await import('@main/core/agents/harness-model-catalog');
    await clearCodexSubscriptionModelCatalog(connectionId);
  }
}

export async function clearAgentAuthExpired(providerId: string, sessionId?: string): Promise<void> {
  const connectionId = await sessionHarnessConnectionId(sessionId);
  if (sessionId && !connectionId) return;
  const handle = await getAgentConfigRuntimeHandle();
  const result = await handle.client.clearAuthExpired({ providerId, connectionId });
  if (!result.success) throw new Error(`clearAuthExpired: ${JSON.stringify(result.error)}`);
}

export async function disposeAgentConfigRuntimeProcess(): Promise<void> {
  rendererWireDispose?.();
  rendererWireDispose = null;
  const { releaseNativeCodexAuthSources } = await import('@main/core/agents/codex-native-auth-source');
  await releaseNativeCodexAuthSources();
  await agentConfigWorker.dispose();
}

/**
 * #5683 —— 登录、登录状态、凭据判断跑哪一份 CLI,由这里定,随请求交给 worker。
 *
 * worker 读不到用户在 Agents 设置里的选择,自己探只会拿到 PATH 上赢的那份:选了切账号 wrapper
 * (如 `claude2`)的用户,点「登录」登进的是另一个账号,状态显示的也是另一个账号的 —— 而会话
 * (#5681 之后)跑的却是选中的那份。每次现解析,理由见 `resolveLocalAgentRunContext`。
 *
 * renderer 送来的同名字段不作数:renderer 合同里没有它(校验会剥掉),这里也总是由宿主覆盖。
 */
export function withHostResolvedCli(
  client: ContractClient<AgentConfigRuntimeContract>
): AgentConfigRuntimeClient {
  const runContextFor = (input: { providerId: string; connectionId?: string; forLogin?: boolean }) =>
    resolveLocalAgentRunContext(input.providerId, {
      role: 'primary',
      connectionId: input.connectionId,
      forLogin: input.forLogin,
    });
  return {
    ...client,
    scanAgentHomes: ({ providerIds, upgradedOnly, firstInstallOnly }) => connectionOperation(() => scanAgentHomes(providerIds, upgradedOnly, firstInstallOnly)),
    importAgentHome: ({ providerId, groups, skip, signInSource }) => connectionOperation(() => importHarnessHome(providerId, groups, skip, false, signInSource)),
    diffAgentHome: ({ providerId }) => connectionOperation(() => diffHarnessHome(providerId)),
    reimportAgentHome: ({ providerId, decisions }) => connectionOperation(() => reimportHarnessHome(providerId, decisions)),
    refreshAgents: async (input) => {
      try {
        if (input.providerId && !listPlugins().some((provider) => provider.metadata.id === input.providerId)) return err({ type: 'unknown-provider' as const, providerId: input.providerId });
        if (input.providerId) await localDependencyManager.probe(input.providerId, { waitForInstallations: true });
        else await localDependencyManager.probeCategory('agent');
        return client.syncHostDependencyLedger(await hostDependencyInventory());
      } catch (error) {
        return err({ type: 'invalid-state' as const, message: String(error) });
      }
    },
    listConnections: (input) => connectionOperation(() => listHarnessConnections(input.providerId)),
    listCustomModels: () => connectionOperation(listCustomModels),
    lookupCustomModelEfforts: ({ ids }) => connectionOperation(() => lookupCustomModelEfforts(ids)),
    saveCustomModel: (input) => ownAccountOperation(() => saveCustomModel(input)),
    removeCustomModel: ({ connectionId }) => connectionOperation(() => removeCustomModel(connectionId)),
    testCustomModel: (input) => connectionOperation(() => testCustomModel(input)),
    detectCustomModelProtocols: (input) => connectionOperation(() => detectCustomModelProtocols(input)),
    createConnection: (input) => ownAccountOperation(() =>
      input.providerId === 'codex' ? beginCodexAccountLogin(input) : createHarnessConnection(input)),
    renameConnection: (input) => connectionOperation(() => renameHarnessConnection(input)),
    // 读模型清单在宿主里做:key 只发给那个地址本身(#2507)。
    removeConnection: ({ stopBusySessions, ...input }) => connectionOperation(async () => {
      // 按原生解析取这份 env:❌ 解开要删的那把 key(它解不开时也得删得掉)。
      const nativeEnv = (await runContextFor({ providerId: input.providerId, connectionId: 'native' })).env;
      const current = (await listHarnessConnections(input.providerId)).some((connection) => connection.current && connection.id === input.connectionId);
      if (current) {
        // 删当前连接 = 一次切换,落回原生(#2507):与「切换连接」同一条路 —— 有会话在忙就先不切(拒绝带着
        // 「关掉并切换」的出路),在跑的会话停下、换回原生凭据,下一条消息接着原对话跑。
        const { switchSubscription } = await import('@main/core/sessions/subscription-switch');
        await switchSubscription(input.providerId, 'native', nativeEnv, { stopBusySessions });
      }
      if (input.providerId === 'codex') {
        const cancelled = await client.cancelLogin(input);
        if (!cancelled.success) throw new Error('Could not stop the Codex sign-in before removing the connection');
      }
      if (input.connectionId === 'native' && input.providerId !== 'antigravity') {
        // The CLI's own sign-in is removed by the CLI's own sign-out, in the root its sign-in writes: the terminal is signed out too.
        const signedOut = await client.signOut({ ...input, runContext: await runContextFor({ ...input, forLogin: true }) });
        if (!signedOut.success) throw new Error(`Could not sign the CLI out: ${'message' in signedOut.error ? signedOut.error.message : signedOut.error.type}`);
      } else await removeHarnessConnection(input.providerId, input.connectionId, { nativeEnv });
      if (input.providerId === 'codex') {
        const { clearCodexSubscriptionModelCatalog } = await import('@main/core/agents/harness-model-catalog');
        await clearCodexSubscriptionModelCatalog(input.connectionId);
      } else {
        const cancelled = await client.cancelLogin(input);
        if (!cancelled.success) throw new Error('Connection removed, but its sign-in process could not be cancelled');
      }
      if (!current) return;
      // 主读数跟着选择走(同 `selectConnection`)。
      const refreshed = await client.refreshAuthStatus({ providerId: input.providerId, runContext: await runContextFor({ providerId: input.providerId }) });
      if (!refreshed.success) throw new Error('Connection removed, but the sign-in status could not be refreshed');
      if (input.providerId === 'codex') readCurrentCodexUsage(withHostResolvedCli(client));
    }),
    selectConnection: ({ stopBusySessions, ...input }) => connectionOperation(async () => {
      if (input.providerId === 'codex') {
        const { switchSubscription } = await import('@main/core/sessions/subscription-switch');
        await switchSubscription(input.providerId, canonicalCodexConnectionId(input.connectionId), {}, { stopBusySessions });
        readCurrentCodexUsage(withHostResolvedCli(client));
        return;
      }
      const status = await client.refreshAuthStatus({ ...input, runContext: await runContextFor(input) });
      if (!status.success) throw new Error('Cannot read the connection’s sign-in status');
      if (input.connectionId !== 'native' && status.data.kind !== 'authenticated') throw new Error('Sign in before using this connection');
      if (harnessHasConnections(input.providerId)) {
        // 已有会话跟着默认订阅走:换凭据前要先停掉在跑的会话(#26)。API Key 连接的家(#2507)同一条:
        // 在跑的进程手里是旧的那把 key,停掉后下一条消息用新连接接着跑。
        const { switchSubscription } = await import('@main/core/sessions/subscription-switch');
        await switchSubscription(input.providerId, input.connectionId, (await runContextFor({ providerId: input.providerId })).env, { stopBusySessions });
      } else {
        await selectHarnessConnection(input.providerId, input.connectionId);
      }
      // Main-provider reading follows the selection; connection login state remains separate.
      const refreshed = await client.refreshAuthStatus({ providerId: input.providerId, runContext: await runContextFor({ providerId: input.providerId }) });
      if (!refreshed.success) throw new Error('Connection selected, but its sign-in status could not be refreshed');
    }),
    // 登录进程的环境由这里定(#2507):其余家的账号是它 CLI 自己那一份 ⇒ 恒按原生解析(CLI 自己的目录、
    // ❌ 默认连接的 key)。renderer 送来什么连接都一样 —— 旧版本的界面没带连接,也不会把选中的 key 带进去。
    startLogin: async (input, options) => {
      const { providerId, connectionId } = input;
      const starting = (async () => {
        ownAccounts.assertAllowed();
        const runContext = await runContextFor({ ...input, connectionId: harnessLoginConnectionId(providerId, connectionId), forLogin: true });
        if (providerId === 'codex') log.info('Codex subscription sign-in started', { connectionId: runContext.connectionId });
        return client.startLogin({ ...input, runContext }, options);
      })();
      if (!isCodexAccountDraft(providerId, connectionId)) return starting;
      codexDraftStarts.set(connectionId, starting);
      try { return await starting; }
      finally {
        if (codexDraftStarts.get(connectionId) === starting) codexDraftStarts.delete(connectionId);
      }
    },
    cancelLogin: async (input, options) => {
      const { providerId, connectionId } = input;
      if (isCodexAccountDraft(providerId, connectionId)) {
        // The dismiss action can arrive while the host is creating the vault and resolving the CLI.
        await codexDraftStarts.get(connectionId)?.catch(() => undefined);
      }
      const result = await client.cancelLogin(input, options);
      if (result.success && isCodexAccountDraft(providerId, connectionId)) {
        const settled = await connectionOperation(async () => { await cancelCodexAccountLogin(connectionId); });
        if (!settled.success) return settled;
      }
      return result;
    },
    refreshAuthStatus: async (input, options) => {
      const status = await client.refreshAuthStatus({ ...input, runContext: await runContextFor(input) }, options);
      const { providerId, connectionId } = input;
      if (status.success && status.data.kind === 'authenticated' && isCodexAccountDraft(providerId, connectionId)) {
        const settled = await connectionOperation(() => completeCodexAccountLogin(connectionId));
        if (!settled.success) return settled;
      }
      if (status.success && status.data.kind === 'unknown' && providerId === 'claude' && connectionId) {
        // A keychain that cannot be read leaves it unknown.
        const signedOut = await claudeConnectionSignedOut(connectionId).catch((error: unknown) => {
          log.warn('Could not read whether a Claude connection has a saved sign-in', { error: String(error) });
          return false;
        });
        if (signedOut) return ok({ kind: 'unauthenticated' as const });
      }
      return status;
    },
    modelCredential: async (input, options) =>
      client.modelCredential({ ...input, runContext: await runContextFor(input) }, options),
    readSubscription: async (input, options) => {
      const runContext = await runContextFor(input);
      const result = await client.readSubscription({ ...input, runContext }, options);
      if (input.providerId !== 'codex' || !result.success) return result;
      return ok(await codexPlanAsReported(runContext.connectionId ?? 'native', result.data));
    },
    readSubscriptionUsage: async (input, options) => {
      const runContext = await runContextFor(input);
      const result = await client.readSubscriptionUsage({ ...input, runContext }, options);
      // The answer stands whether or not its plan can be remembered.
      if (input.providerId === 'codex' && result.success) {
        await recordCodexReportedPlan(runContext.connectionId ?? 'native', result.data).catch((error: unknown) =>
          log.warn('Could not record the reported Codex plan', { error: String(error) }));
      }
      return result;
    },
  };
}

const ownAccountOperation = <T>(operation: () => Promise<T>) => connectionOperation(async () => {
  ownAccounts.assertAllowed();
  return operation();
});

async function connectionOperation<T>(operation: () => Promise<T>): Promise<Result<T, AgentConfigAuthError>> {
  try { return ok(await operation()); }
  catch (error) { return err(connectionFailure(error)); }
}

/** 与 ACP 那条同形(见 acp/runtime-process/host.ts `exposeRendererWire`):开机就挂上,每次 connect 先 `get()`。 */
function exposeRendererWire(): () => void {
  const hostIpc = getHostIpc();
  return exposeWireToWindows(
    {
      ipcMain: hostIpc.ipcMain,
      createMessageChannel: (event) => hostIpc.createMessageChannel(event),
    },
    () => agentConfigWorker.get(),
    (handle) =>
      withValidation(agentConfigContract, forwardController(agentConfigContract, withHostResolvedCli(handle.client)), runtimeWireValidationPolicy()),
    { channel: AGENT_CONFIG_WIRE_CHANNEL }
  );
}

function runtimeWireValidationPolicy() {
  return import.meta.env.DEV ? 'full' : 'inputs';
}
