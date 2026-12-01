import type { TaskCard } from '@gugu/core/shared/ui/taskCardModels'
import { openSessionWithinChat } from '../../session/renderer/features/sidebar/sidebar-session-item'
import { followLink } from '../../lib/guguLinks'

/**
 * A task card opens its task the way the agent's row in the chat's inner column does (⌘/Ctrl-click: beside, as that row's).
 * Another machine's task is found through the link path.
 */
export function openTaskCardSession(task: Pick<TaskCard, 'projectId' | 'sessionId'>, local = true, beside = false): void {
  if (local) openSessionWithinChat(task.projectId, task.sessionId, beside)
  else followLink({ kind: 'session', sessionId: task.sessionId, ...(beside ? { beside: true } : {}) })
}
