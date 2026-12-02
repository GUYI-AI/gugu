import { useSyncExternalStore } from 'react'
import { comparer, computed, reaction } from 'mobx'
import { compareAgentEntries, type ChatAgentEntry } from '@renderer/features/sidebar/chat-agents'
import { sidebarFamilies } from '@renderer/features/sidebar/inner-sidebar-scope'

// 左栏我的 agent 私聊行的「做完未读」(NOTIFY-N15):就是群侧栏里这个 agent 最近那条会话那一行的 emphasis ——
// 同一份侧栏条目(sidebarFamilies)、同一个 sessionStatusLook,❌ 另算一份。私聊行自己的聊天未读照旧另算:
// agent 在会话里回完一轮不是一条聊天消息,只看聊天未读,这一行永远不加粗。

function doneUnreadAgentIds(): readonly string[] {
  const latest = new Map<string, ChatAgentEntry>()
  for (const entry of sidebarFamilies.get().entries) {
    if (!entry.agentUserId) continue
    const known = latest.get(entry.agentUserId)
    if (!known || compareAgentEntries(entry, known) < 0) latest.set(entry.agentUserId, entry)
  }
  return [...latest].filter(([, entry]) => entry.presentation?.emphasis === true).map(([agentUserId]) => agentUserId).sort()
}

// 名单没变就是同一份(useSyncExternalStore 靠它判断要不要重画)。
const doneUnread = computed(doneUnreadAgentIds, { keepAlive: true, equals: comparer.shallow })
const subscribe = (onChange: () => void) => reaction(() => doneUnread.get(), onChange)
const snapshot = () => doneUnread.get()

export function useDoneUnreadAgents(): readonly string[] {
  return useSyncExternalStore(subscribe, snapshot)
}
