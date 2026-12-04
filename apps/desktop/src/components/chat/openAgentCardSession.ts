import type { AgentCard } from '@gugu/core/shared/ui/agentCardModels'
import { isScreenView } from '../../session/renderer/app/screen-layout-actions'
import { appState } from '../../session/renderer/lib/stores/app-state'
import { followLink } from '../../lib/guguLinks'

/** Agent 卡 打开它的任务:与其他入口同一条路;本机卡在屏幕视图上并排打开,保留当前布局(只有 Agent 卡 这样)。 */
export function openAgentCardSession(session: Pick<AgentCard, 'projectId' | 'sessionId'>, local = true): void {
  const beside = local && isScreenView(appState.navigation.currentViewId)
  followLink({ kind: 'session', sessionId: session.sessionId, ...(local ? { projectId: session.projectId } : {}), ...(beside ? { beside: true } : {}) })
}
