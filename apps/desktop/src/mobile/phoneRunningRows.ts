import type { AgentDisplayStatus, ChatItem } from '@gugu/core/shared/types/chat'

type Row = Pick<ChatItem, 'id' | 'kind' | 'peer_user_id' | 'source_chat_id'>

/** Count each working agent once, even if both its DM and the group hosting its task are visible. */
export function phoneRunningRows(
  chats: readonly Row[],
  visible: readonly Row[],
  status: Readonly<Record<string, AgentDisplayStatus>>,
  homes: ReadonlyMap<string, ReadonlySet<string | null>>,
) {
  const agents = new Set<string>()
  const rows = new Set<string>()
  const byId = new Map(visible.map(row => [row.id, row]))
  const groups = new Map(chats.map(row => [row.id, row.source_chat_id ?? row.id]))
  for (const row of visible) {
    const peer = row.peer_user_id
    if (row.kind === 'dm' && peer && status[peer] === 'working') {
      agents.add(peer)
      rows.add(row.id)
    }
  }
  for (const [agent, sources] of homes) {
    if (status[agent] !== 'working') continue
    for (const source of sources) {
      if (!source) continue
      const group = groups.get(source)
      if (!group || byId.get(group)?.kind !== 'group') continue
      agents.add(agent)
      rows.add(group)
    }
  }
  return { count: agents.size, rows }
}
