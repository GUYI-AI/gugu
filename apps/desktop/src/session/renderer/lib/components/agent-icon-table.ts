import { agentIcons } from '@gugu/session-plugins/agent-icons';
import type { AgentIconAsset } from '@shared/core/agents/agent-payload';

/**
 * 图标表:**每个注册过的家**都有一份,与「上架给用户挑」那两道闸无关。
 *
 * ❌ 别改回从 `useAgents()`(= `agents.list()`)里按 id 找 —— 那份名单是「能不能新建」的闸,
 * 本机装了但没上架的家(Amp / Grok / Kimi / Qoder…)不在里面,于是资源库的智能体列表、侧栏会话行、
 * 会话标签、MCP 卡片上这些家全都画不出图标(owner 2026-09-15)。图标是查表,不是入口。
 *
 * The table ships with this page (the same plugin assets the host has), so no machine is asked: a viewer on another
 * machine or on the phone draws the same mark, and `agents.list` carries no icons. `null` = no such plugin.
 */
export function agentIconOf(id: string): AgentIconAsset | null {
  return agentIcons[id] ?? null;
}
