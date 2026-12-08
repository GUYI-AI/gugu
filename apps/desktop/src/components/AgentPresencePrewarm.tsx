import { useEffect, useMemo } from 'react'
import { useChatStore } from '../store/chatContext'
import { prewarmAgentPresence } from '../lib/agentPresenceStore'
import { collectChatAgentUserIds } from '../lib/agentPresencePrewarm'

// @@@3839 D — 只做一件事：会话列表一解析出哪些私聊对象是 agent，就让 presence store 去认识它们，
// 列表行上的状态点因此不必等。群里的 agent 由画它们的界面（会话头部、成员面板）自己订阅时去读。
//
// 为什么是挂在 provider 外的一个组件，而不是写进 store/chat.tsx：预热是**消费**会话列表的结论，
// 不是会话列表的职责，它通过公开 context 读就够了；而那个文件是受行数棘轮冻结的 god file，
// 往里塞一段与它自身契约无关的代码，正是它当初长成 god file 的方式。
export function AgentPresencePrewarm() {
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById')
  // 按 id 集合的**值**建 key：会话列表每次刷新都会给出新数组，按引用会每次都重新预热一遍。
  const agentIdsKey = useMemo(
    () => collectChatAgentUserIds(chats, identitiesById).join(','),
    [chats, identitiesById],
  )
  useEffect(() => {
    if (!agentIdsKey) return
    prewarmAgentPresence(agentIdsKey.split(','))
  }, [agentIdsKey])
  return null
}
