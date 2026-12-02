import { pluginIdForAgentType } from '@gugu/core/agentTypes'
import { ensureAgentInstalled } from '@main/core/agents/ensure-agent-installed'
import { toAgentProviderId } from '@main/core/agents/plugin-registry'

/**
 * 云端 agent.create 落到这台机器、而这台机器还没装这个 agent 时,先装上(#6264)。
 * 与设备 RPC 建会话(session-timeline/create-session.ts)同一个 ensureAgentInstalled ——
 * 那里面走的是设置页「安装」按钮那同一个入口,❌ 不另写一条装法。已装好就立即返回。
 */
export async function ensureSessionpageAgentInstalled(agentType: string, signal?: AbortSignal): Promise<void> {
  await ensureAgentInstalled(toAgentProviderId(pluginIdForAgentType(agentType)), signal)
}
