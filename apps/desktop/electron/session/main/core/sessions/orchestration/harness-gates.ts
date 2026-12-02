import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import type { SessionRuntime } from '@shared/core/sessions/sessions';
import {
  resolveSessionpageSessionIntegration,
  type AgentProviderId,
} from '@gugu/session-plugins/agents';
import { childHarnessDefault } from '../child-harness-default';
import { HarnessNotInstalledError } from '../impl/resolve-agent-executable';
import {
  assertLocalHarnessLaunchable,
  listLocalHarnesses,
  type SessionTransport,
} from '../../agents/session-discovery';
import { listPlugins, toAgentProviderId } from '../../agents/plugin-registry';

/**
 * 显式 harness 必须是 `session_list_harnesses` 提供过的那一份里的 —— 与用户自己新建 agent 时
 * 能选的完全同一份(`listPlugins()` 的双闸)。
 *
 * ⚠️ 只挡**显式**指定。省略 harness 时继承 caller 自己那家、一律不过这道闸:那家可能已经不在提供
 * 列表里(逃生开关起的会话、能力退化的家),而**已经在跑的会话必须继续派得出活** —— 这正是
 * `plugin-registry.ts` 抬头写的「闸挡的是新建入口,不是查表」。
 */
/**
 * 发起会话所属 agent 配的「子 agent 默认 harness」(child-harness-default.ts);与调用方自己的相同 = 等于没配(就是继承)。
 * 会话还没有 agent 身份 = 没配。
 */
export async function callerChildHarnessDefault(callerSessionId: string, callerHarness: string | null): Promise<string | undefined> {
  const identity = await localAgentForSession(callerSessionId, process.env);
  const configured = identity?.gugu_user_id ? await childHarnessDefault(identity.gugu_user_id) : undefined;
  return configured && configured !== callerHarness ? configured : undefined;
}

export function assertOfferedHarness(harnessId: string): AgentProviderId {
  const provider = toAgentProviderId(harnessId);
  if (listPlugins().some((plugin) => plugin.metadata.id === harnessId)) return provider;
  throw new Error(
    `harness '${harnessId}' is not offered on this host; pick one from session_list_harnesses`,
  );
}

/** The registry owns the provider/surface matrix. Resolve it before creating the row so an
 *  undeclared target cannot leave a conversation that can never receive its delegation. */
export async function assertSpawnableSurface(provider: AgentProviderId, transport: SessionRuntime): Promise<void> {
  const integration = resolveSessionpageSessionIntegration(
    provider,
    transport === 'acp' ? 'acp' : 'tui',
  );
  if (integration.messageTransport === 'none') {
    throw new Error(
      `provider ${provider} does not support session messages on ${transport} sessions`,
    );
  }
  // 启动那道闸在建行之前当场过一次(与 session_list_harnesses 问的是同一个函数):起不来就同步报原话,
  // ❌ 先给 id、再在异步启动里失败并删掉会话(调用方只能事后撞上 not a session)。
  try {
    await assertLocalHarnessLaunchable(provider, transport as SessionTransport);
  } catch (error) {
    if (!(error instanceof HarnessNotInstalledError)) throw error;
    // spawn 不替人装:拒绝当场给出两条出路 —— 这台机器上能改用的,和怎么显式装上。
    throw new Error(`${error.message}\n${await missingHarnessWayOut(provider)}`, { cause: error });
  }
}

/** The refusal's way out for a harness this machine does not have: what is installed here, and how to install it. */
async function missingHarnessWayOut(provider: AgentProviderId): Promise<string> {
  const harnesses = await listLocalHarnesses();
  const name = harnesses.find((harness) => harness.id === provider)?.name ?? provider;
  const usable = harnesses.filter((harness) => harness.spawnable && harness.id !== provider).map((harness) => harness.id);
  return [
    usable.length ? `Installed here and spawnable instead: ${usable.join(', ')}.` : 'No other harness is spawnable on this machine.',
    `session_spawn does not install harnesses: a person installs ${name} on this machine in Gugu → Library → Agents → ${name} → Install`
      + ' (a Gugu-managed download, usually a few minutes), then retries.',
  ].join('\n');
}
