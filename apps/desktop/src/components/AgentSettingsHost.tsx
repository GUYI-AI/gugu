import { useEffect, useMemo, useState } from 'react'
import { UI_EVENTS } from '../lib/uiEvents'
import { isMyAgentInUse, useMyAgent } from '../hooks/useContact'
import { useAuth } from '../store/auth'
import { useChatStoreSelect } from '../store/chatContext'
import { contactOf } from '../store/sharedGroupAgents'
import { AgentSettingsModal } from './agentsettings/AgentSettingsModal'

/**
 * 会话「详情」里「智能体设置」那一行打开的设置弹窗:与联系人页「设置」同一个 AgentSettingsModal,停在第一个标签页。
 * 会话页那棵树没有通讯录,只转达 agentUserId;这里按 id 取出那个 agent。有身份就打开,资料还没读到由弹窗自己画占位。
 */
export function AgentSettingsHost() {
  const [agentUserId, setAgentUserId] = useState<string | null>(null)
  useEffect(() => {
    const open = (event: Event) => setAgentUserId((event as CustomEvent<{ agentUserId?: string }>).detail?.agentUserId ?? null)
    window.addEventListener(UI_EVENTS.openAgentSettings, open)
    return () => window.removeEventListener(UI_EVENTS.openAgentSettings, open)
  }, [])
  useMyAgent(agentUserId) // read by its id when a part of it is not held
  const owner = useAuth().user?.id ?? null
  const identity = useChatStoreSelect((store) => (agentUserId ? store.identitiesById[agentUserId] : undefined))
  const profile = useChatStoreSelect((store) => (agentUserId ? store.profilesById[agentUserId] : undefined))
  const agent = useMemo(() => (isMyAgentInUse(identity, profile, owner) ? contactOf(identity!, profile, undefined, owner) : undefined), [identity, profile, owner])
  return agent ? <AgentSettingsModal agent={agent} onClose={() => setAgentUserId(null)} /> : null
}
