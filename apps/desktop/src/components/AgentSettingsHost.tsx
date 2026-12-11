import { useEffect, useState } from 'react'
import { UI_EVENTS } from '../lib/uiEvents'
import { useContact } from '../hooks/useContact'
import { AgentSettingsModal } from './agentsettings/AgentSettingsModal'

/**
 * 会话「详情」里「智能体设置」那一行打开的设置弹窗:与联系人页「设置」同一个 AgentSettingsModal,停在第一个标签页。
 * 会话页那棵树没有通讯录,只转达 agentUserId;这里按 id 取出那个 agent 再画。
 */
export function AgentSettingsHost() {
  const [agentUserId, setAgentUserId] = useState<string | null>(null)
  useEffect(() => {
    const open = (event: Event) => setAgentUserId((event as CustomEvent<{ agentUserId?: string }>).detail?.agentUserId ?? null)
    window.addEventListener(UI_EVENTS.openAgentSettings, open)
    return () => window.removeEventListener(UI_EVENTS.openAgentSettings, open)
  }, [])
  const agent = useContact(agentUserId)
  return agent ? <AgentSettingsModal agent={agent} onClose={() => setAgentUserId(null)} /> : null
}
