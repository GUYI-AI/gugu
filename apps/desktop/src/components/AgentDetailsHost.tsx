import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { hasProfile } from '@gugu/core/shared/types/contacts'
import { useMyAgent } from '../hooks/useContact'
import { useMobileShell } from '../hooks/useMobileShell'
import { agentDetailsBridge, type AgentDetailsPageSlot } from '../lib/agentDetailsBridge'
import { openOwnedAgentDetails } from '../lib/ownedAgentConversation'
import { UI_EVENTS } from '../lib/uiEvents'
import { AgentDetailsPublisher } from './agentsettings/AgentDetailsPublisher'
import { AgentDetailsSheet } from './agentsettings/AgentDetailsSheet'
import { AgentGroupsPage } from './agentsettings/AgentGroupsPage'
import { AgentInstructionsPage } from './agentsettings/AgentInstructionsPage'

/**
 * The shell's side of an agent's 详情. The session page draws the desktop details and has no contacts of its own: this
 * reads the agents it names and draws the pages that need the shell into the room it leaves. 「详情」 asked from
 * elsewhere (contacts, a phone's session menu) opens here too: beside the conversation on desktop, as a page on a phone
 * and for an agent with no conversation to open it beside.
 */
export function AgentDetailsHost() {
  const bridge = agentDetailsBridge()
  const wanted = useSyncExternalStore(bridge.subscribe, bridge.wanted)
  const pages = useSyncExternalStore(bridge.subscribe, bridge.pages)
  const mobile = useMobileShell()
  const [sheetAgentId, setSheetAgentId] = useState<string | null>(null)
  useEffect(() => {
    const open = (event: Event) => {
      const agentId = (event as CustomEvent<{ agentUserId?: string }>).detail?.agentUserId
      if (!agentId) return
      if (mobile) setSheetAgentId(agentId)
      else openOwnedAgentDetails(agentId, () => setSheetAgentId(agentId))
    }
    window.addEventListener(UI_EVENTS.openAgentDetails, open)
    return () => window.removeEventListener(UI_EVENTS.openAgentDetails, open)
  }, [mobile])
  return (
    <>
      {wanted.map((agentId) => <AgentDetailsPublisher key={agentId} agentId={agentId} />)}
      {[...pages].map(([key, slot]) => createPortal(<ShellPage slot={slot} />, slot.element, key))}
      {sheetAgentId ? <AgentDetailsSheet key={sheetAgentId} agentId={sheetAgentId} onClose={() => setSheetAgentId(null)} /> : null}
    </>
  )
}

function ShellPage({ slot }: { slot: AgentDetailsPageSlot }) {
  const { agent } = useMyAgent(slot.agentId)
  if (!agent || !hasProfile(agent)) return null
  return slot.page === 'instructions' ? <AgentInstructionsPage agent={agent} onBack={slot.onBack} />
    : <AgentGroupsPage agent={agent} onBack={slot.onBack} />
}
