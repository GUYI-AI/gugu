import type { AgentCard } from '@gugu/core/shared/ui/agentCardModels'
import { followLink } from '../../lib/guguLinks'

/** Agent 卡 打开它的任务:与其他入口同一条路,整屏打开(owner 12-05:点新建 Agent 卡不分屏)。 */
export function openAgentCardSession(session: Pick<AgentCard, 'projectId' | 'sessionId'>, local = true): void {
  followLink({ kind: 'session', sessionId: session.sessionId, ...(local ? { projectId: session.projectId } : {}) })
}
