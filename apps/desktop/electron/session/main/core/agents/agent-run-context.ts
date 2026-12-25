import { nativeClaudeReviewEnv } from '@gugu/session-core/models/auto-review-source';
import { CN_BUILD } from '@gugu/core/shared/region';
import { CLAUDE_CONNECTION_UNSET_ENV, CODEX_CONNECTION_UNSET_ENV } from './harness-connection-launch';
import type { AgentRunContext, AgentRunRole } from '@gugu/session-core/agents/agent-run-context';
import { pinnedEnv, readProviderSettings } from './agent-spawn-env';
import type { BridgeWait } from '@main/core/agents/acp-bridge';
import { resolveAgentHomeEnv } from '@main/core/agents/agent-home';
import { buildAgentEnv } from '@main/core/pty/pty-env';
import { localLaunchProbeContext } from '@main/core/acp/transport/local-launch-probe';
import { AgentInstallFailedError } from './ensure-agent-installed';
import type { ResolvedShellProfile } from '@main/core/terminal-shell/types';

// @@@region — in the China build Claude Code and Codex are shells around platform models: none of the person's own
// engines, credentials, endpoints, arguments or connections reach a launch.
const CN_ENGINES: readonly string[] = ['claude', 'codex'];
const CN_UNSET_ENV = [...new Set([...CLAUDE_CONNECTION_UNSET_ENV, ...CODEX_CONNECTION_UNSET_ENV, 'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'ANTHROPIC_CUSTOM_HEADERS'])];

type ResolveLocalAgentRunOptions = {
  startRuntime?: { signal?: AbortSignal; preflightOnly?: boolean };
  /** 给哪条腿用 —— **必填**:只有聊天腿配 ACP 桥接(见 `AgentRunRole`)。 */
  role: AgentRunRole;
  shellProfile?: ResolvedShellProfile;
  connectionId?: string;
  sessionId?: string;
  sourceSessionId?: string;
  /** The session's folder (a session start passes it): a Claude connection session's reviewer reads the project and local settings there. */
  cwd?: string;
  forLogin?: boolean;
  /**
   * 只有真会话启动传(#6394):经回调把「等配对的 ACP 桥接下载」这一步报进启动进度。
   * 不传也照样等那次下载(模型目录探针不能拿另一版桥去探,#3174),只是不报进度。
   */
  bridgeWait?: BridgeWait;
};

/**
 * 「这一家跑起来是什么样」—— 本机的**唯一**算法(#5702)。
 *
 * 终端腿、聊天(ACP)腿、模型清单探针、登录 / 登录状态 / 凭据判断,全部从这里取。
 * worker 进程收得下它(见 `agentRunContextSchema`),而 worker 侧**没有**自己算的那一路。
 *
 * ## 每次现算,❌ 不缓存
 *
 * 用户在设置里换了一份拷贝、改了环境变量、加了额外参数,下一次调用就该生效 —— spec 原文是
 * 「不需要重启应用」。想省的那点开销由各自的输入去省:`resolveAgentExecutable` 选择命中时压根
 * 不碰它的 memo,版本探针按「可执行文件 × 参数」记,模型目录按 `inputsHash` 判(#5605)。
 *
 * ## 为什么 env 必须在**主进程**算
 *
 * worker 那份 `process.env` 是 fork 那一刻的快照:用户之后改了 PATH、换了代理、导出了新的
 * API key,worker 全看不见,而主进程看得见。从前两边各算一份 —— 于是同一台机器上,
 * 终端腿连得上、聊天腿连不上,并且不报错。
 */
export async function resolveLocalAgentRunContext(
  providerId: string,
  options: ResolveLocalAgentRunOptions
): Promise<AgentRunContext> {
  if (CN_BUILD && !CN_ENGINES.includes(providerId)) throw new Error(`${providerId} is not available in this edition`);
  const [chosenCli, settings, configRootEnv] = await Promise.all([
    resolveCli(providerId, providerId === 'codex' && !!options.startRuntime),
    CN_BUILD ? undefined : readProviderSettings(providerId),
    resolveAgentHomeEnv(providerId),
  ]);

  const env = buildAgentEnv({
    agentApiVars: !CN_BUILD,
    includeShellVar: true,
    shellProfile: options.shellProfile,
    // 用户在 Agents 设置里填的环境变量。从前只有终端腿读得到这一格 —— 聊天腿、登录、
    // 模型探针全都读不到,于是「我明明在设置里配了 base URL」在一半的界面上不成立。
    providerVars: settings?.env ?? {},
  });
  // The login shell's own variables come through whole, so the account ones are taken out by name.
  if (CN_BUILD) for (const key of CN_UNSET_ENV) delete env[key];
  const pinned = pinnedEnv(providerId);
  let cli = chosenCli;
  if (providerId === 'codex' && options.startRuntime) {
    cli = await prepareCodexExecutable(cli, options.role, { ...env, ...configRootEnv, ...pinned }, options.startRuntime);
  }
  if (options.startRuntime?.preflightOnly) return { cli, env, configRootEnv, pinnedEnv: pinned, extraArgs: [] };
  // 桥接按这份 CLI 的版本配(#6394)。探版本时带上关自更新的那格:别让 `--version` 顺手把它升了。
  const { resolveHostAcpAdapterEntry } = await import('@main/core/agents/acp-bridge');
  const acpAdapterEntry = await resolveHostAcpAdapterEntry(
    providerId,
    options.role,
    cli,
    { ...env, ...pinned },
    options.bridgeWait
  );

  const { resolveHostAcpCliVersion } = await import('@main/core/agents/acp-bridge');
  const cliVersion = await resolveHostAcpCliVersion(providerId, cli, { ...env, ...configRootEnv, ...pinned });

  const connection = await resolveRunConnection(providerId, options, env, configRootEnv);

  return {
    cli,
    ...(cliVersion ? { cliVersion } : {}),
    env,
    pinnedEnv: pinned,
    // 这一家要不要另一个 node 跑(打包机上的 electron 不带 import attributes 时用它)。
    // worker 从前读自己那份 `process.env.GUGU_NODE_BIN` —— 快照,且模型探针那条路压根没读。
    runtimeExecutable: process.env.GUGU_NODE_BIN?.trim() || undefined,
    ...(acpAdapterEntry ? { acpAdapterEntry } : {}),
    ...connection,
    // 同一格的另一半:用户填的额外参数,后面接所选连接要的参数(Codex API 连接的 `-c` provider)。
    // 判据见 `composeAgentSpawnEnv` 的叠放顺序说明。
    extraArgs: [...parseExtraArgs(settings?.extraArgs), ...(connection.extraArgs ?? [])],
    // 聊天(ACP)腿不吃上面那一格,连接的那几个参数单独递过去(见 `AgentRunContext.connectionArgs`)。
    ...(connection.extraArgs?.length ? { connectionArgs: [...connection.extraArgs] } : {}),
    configRootEnv: { ...configRootEnv, ...connection.configRootEnv },
  };
}

// A wrapper can start successfully but fail to launch Codex (e.g. exit 127 for a missing runtime).
// The process-group executor puts exit codes in cause.code and spawn failures in probe.errno.
function brokenCodexProbe(error: import('./session-runtime-compatibility').SessionRuntimeCompatibilityError): boolean {
  if (error.code !== 'runtime-version-probe-failed') return false;
  if (error.probe?.errno) return ['ENOENT', 'ENOEXEC'].includes(error.probe.errno);
  const exit = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof exit === 'number' && exit > 0 && exit !== 126;
}

async function prepareCodexExecutable(cli: AgentRunContext['cli'], role: AgentRunRole, env: Record<string, string>, start: { signal?: AbortSignal }): Promise<AgentRunContext['cli']> {
  const { signal } = start;
  const { hostDependencyStore } = await import('../dependencies/host-dependency-store');
  signal?.throwIfAborted();
  const selection = await hostDependencyStore.getSelection('local', 'codex');
  if (selection && selection.kind !== 'auto') return cli;
  const { getPlugin } = await import('./plugin-registry');
  const { resolveSessionRuntimeCompatible, SessionRuntimeCompatibilityError } = await import('./session-runtime-compatibility');
  const { diskFileStamp } = await import('@gugu/session-core/exec');
  const { sessionBundle: descriptor, hostDependency: { versionLine } } = getPlugin('codex').capabilities;
  const check = async (path: string) => {
    try {
      await resolveSessionRuntimeCompatible({ providerId: 'codex', surface: role === 'tui' ? 'app-server' : 'acp',
        descriptor, executable: path, versionLine, executionContext: localLaunchProbeContext, env, fileStamp: diskFileStamp, signal });
      return true;
    } catch (error) {
      if (!(error instanceof SessionRuntimeCompatibilityError)
        || (error.code !== 'runtime-version-unsupported' && !brokenCodexProbe(error))) throw error;
      return false;
    }
  };
  if (cli.kind === 'resolved' ? await check(cli.path) : cli.code !== 'harness-not-installed') return cli;
  const { installAgent } = await import('./agent-installs');
  signal?.throwIfAborted();
  const result = await installAgent('codex', 'mise', selection?.registry, { signal, keepSelection: true });
  signal?.throwIfAborted();
  if (!result.success) throw new AgentInstallFailedError('codex', result.error);
  const installed = await resolveCli('codex');
  if (installed.kind !== 'resolved' || !await check(installed.path)) throw new AgentInstallFailedError('codex', new Error('Managed Codex was not runnable after installation'));
  return installed;
}

async function resolveRunConnection(
  providerId: string,
  options: ResolveLocalAgentRunOptions,
  env: Record<string, string>,
  configRootEnv: Record<string, string>,
): Promise<Partial<AgentRunContext>> {
  // Account credentials and the session's chosen model have separate owners.
  const connection: Partial<AgentRunContext> = CN_BUILD ? { unsetEnv: CN_UNSET_ENV } : await import('./harness-connections').then(({ resolveHarnessConnection }) =>
    resolveHarnessConnection(providerId, {
      connectionId: options.connectionId,
      sessionId: options.sessionId,
      sourceSessionId: options.sourceSessionId,
      forLogin: options.forLogin,
      // 用户在 shell 里导出的 CLAUDE_CONFIG_DIR / CODEX_HOME 就在这份 env 里:「用户自己的配置根」按它算。
      nativeEnv: env,
    }));
  if (options.sessionId && !CN_BUILD) {
    const { resolveCustomModelRunContext } = await import('./custom-model-run-context');
    const custom = await resolveCustomModelRunContext(providerId, options.sessionId, options.sourceSessionId, options.role === 'acp',
      { env: { ...env, ...configRootEnv }, ...(options.cwd ? { cwd: options.cwd } : {}) });
    Object.assign(connection, custom, { unsetEnv: [...(connection.unsetEnv ?? []), ...(custom.unsetEnv ?? [])] });
  }
  if (providerId === 'claude') await applyClaudeReviewContext(options, env, configRootEnv, connection);
  return connection;
}

async function applyClaudeReviewContext(
  options: ResolveLocalAgentRunOptions,
  env: Record<string, string>,
  configRootEnv: Record<string, string>,
  connection: Partial<AgentRunContext>,
): Promise<void> {
  if (options.sessionId && !connection.customModel) {
    // A Gugu-model session: the host resolves its reviewer (the launch arms the same one on the session ticket).
    const { sessionPlatformModel } = await import('@main/core/sessions/platform-model-selection');
    const own = await sessionPlatformModel(options.sessionId);
    const decided = own === undefined && options.sourceSessionId ? await sessionPlatformModel(options.sourceSessionId) : own;
    if (decided?.modelId) {
      const { platformClaudeReviewContext } = await import('./claude-reviewer');
      Object.assign(connection, await platformClaudeReviewContext(decided.modelId, options.role === 'acp' ? 'acp' : 'pty', { ...env, ...configRootEnv }));
    }
  }
  if (!connection.customModel) {
    const credentialFacts = { ...env };
    for (const key of connection.unsetEnv ?? []) delete credentialFacts[key];
    const reviewerEnv = nativeClaudeReviewEnv({ ...credentialFacts, ...connection.credentialEnv });
    if (Object.keys(reviewerEnv).length) connection.credentialEnv = { ...connection.credentialEnv, ...reviewerEnv };
  }
}

/**
 * 解析失败不抛:它作为 `unresolved` 带着解析器自己的诊断原文进 worker,由调用边界照常报出 ——
 * 与从前 worker 自己找不到时用户看到的是同一条路,只是消息换成了真正的原因。
 */
async function resolveCli(providerId: string, launch = false): Promise<AgentRunContext['cli']> {
  // 动态 import:与 harness-model-catalog-wiring 同一个理由 —— 解析器那条链会在加载时读库。
  const { resolveLocalAgentCli } = await import('@main/core/acp/transport/local-agent-cli');
  const { HarnessNotInstalledError, HarnessUpdatingError } = await import('@main/core/sessions/impl/resolve-agent-executable');
  try {
    return { kind: 'resolved', path: await (launch ? resolveLocalAgentCli(providerId, true) : resolveLocalAgentCli(providerId)) };
  } catch (error) {
    const code = error instanceof HarnessNotInstalledError ? 'harness-not-installed'
      : error instanceof HarnessUpdatingError ? 'harness-updating' : undefined;
    return { kind: 'unresolved', message: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) };
  }
}

function parseExtraArgs(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value.trim().split(/\s+/);
}
