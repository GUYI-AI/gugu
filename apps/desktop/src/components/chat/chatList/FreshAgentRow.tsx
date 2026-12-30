import { IdentityDetail } from '@/components/IdentityDetail'
import { AgentFace } from '@/components/AgentFace'
import { ListRow } from '@/components/ui/ListRow'
import { useRowContextMenu } from '@/hooks/useRowContextMenu'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import type { SidebarFreshAgent } from '@/lib/sidebarChatsBridge'
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList'

/**
 * gugu-dev#2304 — the row of an agent the task page has just created, drawn by this list in the place the agent's
 * conversation will take (`sidebarFreshLines`), from the send on: the conversation takes that place over without the
 * row moving. The same row a conversation gets (`ListRow`, as ChatRow composes it), fed from what the task page knows.
 *
 * Its name reads 「Generating name…」 until the host names the agent (`useShownAgentName`, counted from when the task was
 * created); its face arrives where its placeholder stood (`AgentFace`).
 */
export function FreshAgentRow({ agent }: { agent: SidebarFreshAgent }) {
  const identity = useAvatarIdentity(agent.agentUserId ?? '')
  const name = useShownAgentName({ name: identity?.display_name || agent.title, createdAt: new Date(agent.time).toISOString() })
  const menu = useRowContextMenu()
  return (
    <div onContextMenu={menu.onContextMenu}>
      <ListRow
        role="option"
        aria-selected={agent.lit}
        tabIndex={-1}
        selected={agent.lit}
        data-chat-row={`task:${agent.sessionId}`}
        data-fresh-agent-row={agent.sessionId}
        onClick={(event) => agent.open(event.metaKey || event.ctrlKey)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            agent.open()
          }
        }}
        leading={<AgentFace agentUserId={agent.agentUserId} name={name} size={ONE_LIST_AVATAR_PX} />}
        title={<>{name}<IdentityDetail id={agent.agentUserId} placement="list" /></>}
        // Two lines like every conversation row, nothing said yet: the second line stays, empty (OneListRow).
        subtitle=""
      />
      {menu.menuPos ? agent.menu(menu.menuPos, menu.closeMenu) : null}
    </div>
  )
}
