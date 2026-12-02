import type { AgentStatusView } from '@gugu/core/shared/agentStatus'
import { presentAgentStatus, type AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation'
import { observedAgentPresence } from '../agentPresenceMobx'

/**
 * 一条任务画成什么,侧栏(挂着的、别的机器列出的)、Needs You、手机会话列表都调它。
 * 有身份的 agent 只看共享的 presence(与头像、群里同一份),❌ 退回任务目录;没有身份的任务读宿主的任务读数。
 * 未读是看的人这一轴:presence 不带它(聊天侧不加粗),任务面把任务自己的 unseen 叠上去 —— 可达与读数仍是 presence 的,
 * 同一个 presentAgentStatus,做完未读才加粗(NOTIFY-N15)。
 */
export function sessionStatusLook(session: {
  agentUserId: string | null | undefined
  reading: AgentStatusView | null
  unseen: boolean
  hostOnline: boolean
}): AgentStatusPresentation | null {
  if (session.agentUserId) {
    const { presentation, reading } = observedAgentPresence(session.agentUserId)
    // 只有静止的「在线 / 空闲」那一格会因为未读变成「做完」;别的格(在跑、需要你、不在线…)与未读无关。
    const settled = presentation.tone === 'online' || presentation.tone === 'idle'
    if (!session.unseen || !settled || !reading) return presentation
    return presentAgentStatus({ reading, unseen: true, reachability: presentation.tone === 'online' ? 'online' : undefined })
  }
  return presentAgentStatus({ reading: session.reading, unseen: session.unseen, hostOnline: session.hostOnline })
}
