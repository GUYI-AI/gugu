import { useEffect, useMemo, useState } from 'react'
import { UI_EVENTS } from '../lib/uiEvents'
import { isMyAgentInUse, useMyAgent } from '../hooks/useContact'
import { useAuth } from '../store/auth'
import { useChatStoreSelect } from '../store/chatContext'
import { contactOf } from '../store/sharedGroupAgents'
import { AgentSettingsModal } from './agentsettings/AgentSettingsModal'
import { createPortal } from 'react-dom'
import { hasProfile } from '@gugu/core/shared/types/contacts'
import { useAgentDetailsSlots } from '../lib/agentDetailsSlots'
import { useAgentHeaderStatus } from '../hooks/useAgentHeaderStatusText'
import { useAgentPause } from './agentsettings/useAgentPause'
import { useTranslation } from 'react-i18next'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import type { AgentSettingsTab } from './agentsettings/types'

export function AgentSettingsHost() {
  const slots = useAgentDetailsSlots()
  const [request, setRequest] = useState<{ agentUserId: string; tab?: AgentSettingsTab } | null>(null)
  useEffect(() => {
    const open = (event: Event) => setRequest((event as CustomEvent<typeof request>).detail)
    window.addEventListener(UI_EVENTS.openAgentSettings, open)
    return () => window.removeEventListener(UI_EVENTS.openAgentSettings, open)
  }, [])
  const agent = useOwnedContact(request?.agentUserId ?? null)
  return <>
    {slots.map((slot, index) => <AgentDetailsFields key={`${slot.agentId}:${index}`} {...slot} />)}
    {agent && request && <AgentSettingsModal key={`${agent.id}:${request.tab}`} agent={agent} initialTab={request.tab} focused={!!request.tab} onClose={() => setRequest(null)} />}
  </>
}

function AgentDetailsFields({ agentId, header, setPause }: ReturnType<typeof useAgentDetailsSlots>[number]) {
  const agent = useOwnedContact(agentId)
  if (!agent || !hasProfile(agent)) return null
  return createPortal(<AgentDetailsHeader agent={agent} setPause={setPause} />, header)
}

function AgentDetailsHeader({ agent, setPause }: { agent: ContactWithProfile; setPause: ReturnType<typeof useAgentDetailsSlots>[number]['setPause'] }) {
  const { t } = useTranslation('agents')
  const status = useAgentHeaderStatus(agent.id)
  const { paused, busy, failed, change } = useAgentPause(agent)
  useEffect(() => {
    setPause({ agentId: agent.id, paused, busy, change })
    return () => setPause(null)
  }, [agent.id, paused, busy, change, setPause])
  return <div className="text-center text-[length:var(--font-caption)] text-[var(--muted-fg)]">
      {paused ? t('settings.profile.paused') : status.text}
      {failed && <div role="alert">{t('settings.profile.pauseFailed')}</div>}
      {agent.bio && <div className="line-clamp-2 break-words" title={agent.bio}>{agent.bio}</div>}
    </div>
}

function useOwnedContact(agentUserId: string | null) {
  useMyAgent(agentUserId)
  const owner = useAuth().user?.id ?? null
  const identity = useChatStoreSelect((store) => (agentUserId ? store.identitiesById[agentUserId] : undefined))
  const profile = useChatStoreSelect((store) => (agentUserId ? store.profilesById[agentUserId] : undefined))
  const agent = useMemo(() => (isMyAgentInUse(identity, profile, owner) ? contactOf(identity!, profile, undefined, owner) : undefined), [identity, profile, owner])
  return agent
}
