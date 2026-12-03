import type { ForkSessionRequest, LoadSessionRequest, NewSessionRequest } from '@agentclientprotocol/sdk';
import { resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { composeAgentSpawnEnv } from '@gugu/session-core/agents/agent-run-context';
import { INITIAL_CONFIG_OPTIONS_META } from '../connection/acp-agent-connection';
import { ephemeralForkMeta, sessionOpenMeta } from './start-input-meta';
import type { AcpRuntimeDeps, AcpStartInput } from './types';

type SetupRequestDeps = Pick<AcpRuntimeDeps, 'agentHost'>;
type SetupConnection = { supportsInitialConfigOptions?: boolean };

/**
 * Send the permission tier and any own model together so the adapter never validates an intermediate state (#1878).
 * Platform models are pinned at spawn. `applyStartupSettings` reports refused values.
 */
export function initialConfigMeta(deps: SetupRequestDeps, input: AcpStartInput, connection: SetupConnection): Record<string, unknown> | undefined {
  if (!connection.supportsInitialConfigOptions) return undefined;
  const provider = deps.agentHost.get(input.providerId);
  const live = provider?.capabilities.acp.liveSettings;
  const entries: { configId: string; value: string }[] = [];
  const mode = provider?.capabilities.autoApprove.modes?.[resolveSessionPermissionMode(input)]?.id;
  const custom = input.runContext?.customModel;
  const model = !input.platformModel && input.model
    ? (custom?.model === input.model ? custom.runtimeOption : input.model)
    : undefined;
  for (const [setting, value] of [[live?.permission, mode], [live?.model, model]] as const) {
    if (value && setting?.channel === 'acp-config-option' && setting.configId) entries.push({ configId: setting.configId, value });
  }
  return entries.length > 0 ? { [INITIAL_CONFIG_OPTIONS_META]: entries } : undefined;
}

/** 与启动这一家时同一份 env(含托管配置根的 env),插件按它找自己的目录与存档。 */
export function providerEnv(input: AcpStartInput): Record<string, string> {
  return composeAgentSpawnEnv(input.runContext, { hostInjections: [input.capabilitySpawnEnv] });
}

// The ACP start interceptor injects session-scoped MCP servers and platform metadata without exposing owner credentials.
const sessionMcpServers = (input: AcpStartInput) => (input.mcpServers ?? []) as NewSessionRequest['mcpServers'];

// @@@sessionpage Host-supplied MCP servers keep the tools on loopback without passing the owner's credential. @@@2503 Forward session billing metadata when the host includes it.
export function buildNewSessionRequest(deps: SetupRequestDeps, input: AcpStartInput, connection: SetupConnection): NewSessionRequest {
  const meta = { ...sessionOpenMeta(input)._meta, ...initialConfigMeta(deps, input, connection) };
  return {
    cwd: input.cwd,
    mcpServers: sessionMcpServers(input),
    ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  };
}

/**
 * Ephemeral side chats leave no history. Shared forks persist so they can reopen.
 */
export function buildForkSessionRequest(
  deps: SetupRequestDeps,
  input: AcpStartInput,
  sourceProviderSessionId: string,
  ephemeral: boolean,
  connection: SetupConnection,
): ForkSessionRequest {
  // ❌ Spreading sessionOpenMeta alone would omit metadata without platform billing and silently persist an ephemeral fork.
  const envelope = sessionOpenMeta(input)._meta;
  return {
    cwd: input.cwd,
    sessionId: sourceProviderSessionId,
    mcpServers: sessionMcpServers(input),
    // Keep metadata even without platform billing: Codex reads `gugu.ephemeralFork`, Claude reads `persistSession`.
    _meta: {
      ...(ephemeral ? ephemeralForkMeta(envelope) : (envelope ?? {})),
      // Billing switches keep the same agent and need no new-agent handoff.
      gugu: { ephemeralFork: ephemeral, ...(input.forkKeepsAgent ? { forkKeepsAgent: true } : {}) },
      ...initialConfigMeta(deps, input, connection),
    },
  };
}

// Without that metadata, Claude uses its own settings and key on reopen while the UI and reserved credits still say platform.
/**
 * Claude forwards `_meta` to its new process on load. Preserve the platform gateway and session token on reopen.
 */
export function buildLoadSessionRequest(
  deps: SetupRequestDeps,
  input: AcpStartInput,
  providerSessionId: string,
  connection: SetupConnection,
): LoadSessionRequest {
  const { _meta } = sessionOpenMeta(input);
  const initial = initialConfigMeta(deps, input, connection);
  // Both ACP versions read `history.replay`; v2 uses it to omit `replayFrom` (#980).
  const opened = initial ? { ..._meta, ...initial } : _meta;
  const meta = input.replayHistory === false ? { ...opened, history: { replay: false } } : opened;
  return {
    cwd: input.cwd,
    sessionId: providerSessionId,
    mcpServers: sessionMcpServers(input),
    ...(meta ? { _meta: meta } : {}),
  };
}
