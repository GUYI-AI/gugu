import { IdentityDetail } from '@/components/IdentityDetail'
import { AgentFace } from '@/components/AgentFace'
import { ListRow } from '@/components/ui/ListRow'
import { useRowContextMenu } from '@/hooks/useRowContextMenu'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import type { SidebarTask } from '@/lib/sidebarChatsBridge'
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList'

/**
 * The row of a task whose agent has an identity and no conversation yet (gugu-dev#2304: just created, from the send on),
 * in the place that conversation takes (`sidebarTaskLines`). The same row a conversation gets (`ListRow`, as ChatRow
 * composes it), fed from what the task page knows.
 *
 * Its name reads 「Generating name…」 until the host names the agent (`useShownAgentName`); its face arrives where its
 * placeholder stood (`AgentFace`).
 */
export function TaskAgentRow({ agent, draggableAgent }: { agent: SidebarTask; draggableAgent?: boolean }) {
  const identity = useAvatarIdentity(agent.agentUserId ?? '')
  const name = useShownAgentName({ name: identity?.display_name || agent.title, createdAt: new Date(agent.time).toISOString() })
  const menu = useRowContextMenu()
  return (
    <div onContextMenu={menu.onContextMenu}>
      <ListRow
        draggable={draggableAgent || undefined}
        data-drag-agent={draggableAgent ? agent.agentUserId : undefined}
        data-drag-name={draggableAgent ? name : undefined}
        role="option"
        aria-selected={agent.lit}
        tabIndex={-1}
        selected={agent.lit}
        data-chat-row={`task:${agent.sessionId}`}
        data-task-agent-row={agent.sessionId}
        onClick={(event) => agent.open(event.metaKey || event.ctrlKey)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            agent.open()
          }
        }}
        leading={<AgentFace agentUserId={agent.agentUserId} name={name} size={ONE_LIST_AVATAR_PX} status={agent.status} />}
        title={<>{name}<IdentityDetail id={agent.agentUserId} placement="list" /></>}
        // Two lines like every conversation row, nothing said yet: the second line stays, empty (OneListRow).
        subtitle=""
      />
      {menu.menuPos ? agent.menu(menu.menuPos, menu.closeMenu) : null}
    </div>
  )
}
