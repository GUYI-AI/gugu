import { useEffect, useState } from 'react'
import { AgentSettingsModal } from './agentsettings/AgentSettingsModal'
import { UI_EVENTS } from '../lib/uiEvents'
import { log } from '@renderer/utils/logger'
import { useAuth } from '../store/auth'
import { useOwnedAgentContact } from '../store/contactsContext'

/** 会话「详情」页的「智能体设置」:会话页是另一棵树,够不到通讯录;这里用壳的通讯录打开联系人页的同一个设置窗,停在第一页。 */
export function AgentSettingsHost() {
  const [agentUserId, setAgentUserId] = useState<string | null>(null)
  const agent = useOwnedAgentContact(agentUserId, useAuth().user?.id)
  useEffect(() => {
    const open = (event: Event) => setAgentUserId((event as CustomEvent<{ agentUserId: string }>).detail.agentUserId)
    window.addEventListener(UI_EVENTS.sessionpageAgentSettings, open)
    return () => window.removeEventListener(UI_EVENTS.sessionpageAgentSettings, open)
  }, [])
  const missing = agentUserId !== null && !agent
  useEffect(() => {
    if (!missing) return
    log.error('[agent-settings] asked for an agent that is not mine in the contacts', { agentUserId })
    setAgentUserId(null)
  }, [missing, agentUserId])
  return agent ? <AgentSettingsModal agent={agent} onClose={() => setAgentUserId(null)} /> : null
}
