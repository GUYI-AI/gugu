import { describe, expect, it } from 'vitest'
import { agentTaskHomes } from '@/lib/sidebarOneList'

const session = (conversationId: string, agentId: string, parentConversationId?: string) =>
  ({ conversationId, projectId: 'p', agent: { userId: agentId }, ...(parentConversationId ? { parentConversationId } : {}) }) as never

describe('where a fork stands in the one list', () => {
  it('under its listed parent; on a row of its own once no machine lists the parent (archived)', () => {
    const listedParent = agentTaskHomes([{ sessions: [session('parent', 'agent-p'), session('fork', 'agent-f', 'parent')] }])
    expect(listedParent.onlyForks.has('agent-f')).toBe(true)
    expect(listedParent.withTopLevelTask.has('agent-f')).toBe(false)
    const archivedParent = agentTaskHomes([{ sessions: [session('fork', 'agent-f', 'parent')] }])
    expect(archivedParent.onlyForks.has('agent-f')).toBe(false)
    expect(archivedParent.withTopLevelTask.has('agent-f')).toBe(true)
  })
})
