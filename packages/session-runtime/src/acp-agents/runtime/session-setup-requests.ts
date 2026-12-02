import type { ForkSessionRequest, LoadSessionRequest, NewSessionRequest } from '@agentclientprotocol/sdk';
import { resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { composeAgentSpawnEnv } from '@gugu/session-core/agents/agent-run-context';
import { INITIAL_CONFIG_OPTIONS_META } from '../connection/acp-agent-connection';
import { ephemeralForkMeta, sessionOpenMeta } from './start-input-meta';
import type { AcpRuntimeDeps, AcpStartInput } from './types';

type SetupRequestDeps = Pick<AcpRuntimeDeps, 'agentHost'>;

/**
 * The initial values a setup request carries (`session/new`, `session/resume`, `session/fork`), so the session answers
 * in the state this start asks for instead of the adapter's own default followed by one setter per value — each
 * intermediate state would be checked as if it were final (#1878: a model refused under the adapter's transient
 * `auto`). Only the permission tier and an own model the start already names; a platform model is pinned at spawn,
 * and a value the adapter refuses is reported by the confirming steps of `applyStartupSettings`.
 */
export function initialConfigMeta(deps: SetupRequestDeps, input: AcpStartInput, connection: { supportsInitialConfigOptions?: boolean }): Record<string, unknown> | undefined {
  if (!connection.supportsInitialConfigOptions) return undefined;
  const provider = deps.agentHost.get(input.providerId);
  const live = provider?.capabilities.acp.liveSettings;
  const entries: { configId: string; value: string }[] = [];
  const modeId = provider?.capabilities.autoApprove.modes?.[resolveSessionPermissionMode(input)]?.id;
  if (modeId && live?.permission?.channel === 'acp-config-option' && live.permission.configId) {
    entries.push({ configId: live.permission.configId, value: modeId });
  }
  const model = initialConfigModel(input);
  if (model && live?.model?.channel === 'acp-config-option' && live.model.configId) {
    entries.push({ configId: live.model.configId, value: model });
  }
  return entries.length > 0 ? { [INITIAL_CONFIG_OPTIONS_META]: entries } : undefined;
}

function initialConfigModel(input: AcpStartInput): string | undefined {
  const custom = input.runContext?.customModel;
  return !input.platformModel && input.model
    ? (custom?.model === input.model ? custom.runtimeOption : input.model)
    : undefined;
}

/** 与启动这一家时同一份 env(含托管配置根的 env),插件按它找自己的目录与存档。 */
export function providerEnv(input: AcpStartInput): Record<string, string> {
  return composeAgentSpawnEnv(input.runContext, { hostInjections: [input.capabilitySpawnEnv] });
}

// @@@sessionpage TASKPAGE-FUSION — honor host-injected session MCP servers (previously hardcoded []).
// The gugu host sets input.mcpServers at the main-process ACP interceptor so a session-page session gets
// its loopback HTTP Gugu tool surfaces through session/new without exposing the owner credential.
// @@@2503 平台额度注入信封,与上面的 mcpServers 同源:宿主在主进程 ACP start 拦截处按会话签发,
// 我们原样挂到 `_meta` 上。没有它(BYOK/默认会话)就一个字段都不加,请求与从前逐字节相同。
export function buildNewSessionRequest(deps: SetupRequestDeps, input: AcpStartInput, connection: { supportsInitialConfigOptions?: boolean }): NewSessionRequest {
  const { _meta } = sessionOpenMeta(input);
  const meta = { ..._meta, ...initialConfigMeta(deps, input, connection) };
  return {
    cwd: input.cwd,
    mcpServers: (input.mcpServers ?? []) as NewSessionRequest['mcpServers'],
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  };
}

/**
 * @param ephemeral 运行时分叉(侧边聊天)= `true`,产物不许在用户的 harness 里留痕;
 *                  持久分叉(spec session-fork-share 的 fork)= `false`,产物**就是要**
 *                  落库、要能重开 —— 给它扣上不落库的开关等于造一条重开即消失的会话。
 */
export function buildForkSessionRequest(
  deps: SetupRequestDeps,
  input: AcpStartInput,
  sourceProviderSessionId: string,
  ephemeral: boolean,
  connection: { supportsInitialConfigOptions?: boolean },
): ForkSessionRequest {
  // ❌ 不用 `...sessionOpenMeta(input)`:没有平台信封时它返回 `{}`,`_meta` 会整个缺席,
  // 不落历史这件事就只在「恰好走了平台额度」的会话上成立。分叉一律带信封。
  const envelope = sessionOpenMeta(input)._meta;
  return {
    cwd: input.cwd,
    sessionId: sourceProviderSessionId,
    mcpServers: (input.mcpServers ?? []) as ForkSessionRequest['mcpServers'],
    // `gugu.ephemeralFork` 是给**咕咕自己的桥**看的(codex 的 `thread/fork` 有 `ephemeral`
    // 这一等开关);claude 那边由 `ephemeralForkMeta` 的 `persistSession` 承载。
    // 两家各有各的名字,所以两个都写 —— ❌ 不许只写一个然后假设对面认得。
    _meta: {
      ...(ephemeral ? ephemeralForkMeta(envelope) : (envelope ?? {})),
      // `forkKeepsAgent`:换计费路的分叉,同一个 agent 接着干 —— 桥 ❌ 给它补「你是分叉出来的新 agent」的交接。
      gugu: { ephemeralFork: ephemeral, ...(input.forkKeepsAgent ? { forkKeepsAgent: true } : {}) },
      ...initialConfigMeta(deps, input, connection),
    },
  };
}

/**
 * 重开一条会话走的是这一条,它**必须同样带上 `_meta`**。
 *
 * 适配器的 loadSession 把 `params._meta` 原样转给它内部的 createSession —— 也就是说重开时那个新起的
 * claude 进程,拿到的中转地址与令牌完全来自这一份信封。漏掉它,重开后的会话就退回用户自己的
 * `~/.claude/settings.json`:界面上这条会话还写着咕咕的模型,请求却打到用户自己的网关,而积分那边
 * 早已按平台会话预留 —— 正是 spec 禁止的「界面写 A、实际跑 B」,且只在**重开**这一步发作,
 * 首轮一切正常,最难被发现。(矩阵 L3-CUI 格真机复验这一条。)
 */
export function buildLoadSessionRequest(
  deps: SetupRequestDeps,
  input: AcpStartInput,
  providerSessionId: string,
  connection: { supportsInitialConfigOptions?: boolean },
): LoadSessionRequest {
  const { _meta } = sessionOpenMeta(input);
  const initial = initialConfigMeta(deps, input, connection);
  // #980 不重放 = ACP v2 的「不带 replayFrom」。v1 适配器没有这一格,`_meta.history.replay` 是两边都认的那根线
  // (v2 通道据它决定带不带 replayFrom,Codex 适配器也认它)。
  const opened = initial ? { ..._meta, ...initial } : _meta;
  const meta = input.replayHistory === false ? { ...opened, history: { replay: false } } : opened;
  return {
    cwd: input.cwd,
    sessionId: providerSessionId,
    mcpServers: (input.mcpServers ?? []) as LoadSessionRequest['mcpServers'],
    ...(meta ? { _meta: meta } : {}),
  };
}
