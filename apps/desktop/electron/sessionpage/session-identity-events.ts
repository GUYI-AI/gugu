import type { EventDefinition } from '../../src/session/shared/lib/ipc/events'
import { sessionpageAgentProvisionedEvent, sessionpageBirthGroupJoinEvent } from '../../src/session/shared/lib/ipc/sessionpage-identity-contract'
import { createLogger } from '../lib/logger'
import type { AgentRenamed } from './agent-rename-notice'
import { deferAgentRenameNotice } from './device-delivery-bridge'
import { onSessionpageAgentProvisioned } from './emdash-agent-provisioning'
import { onSessionpageBirthGroupJoin } from './sessionpage-birth-group-join'

export function installSessionIdentityEvents({
  sendToWindow, emdashBridge, onSessionpageSessionLive,
}: {
  sendToWindow: (channel: string, payload: object) => void
  emdashBridge: () => Pick<typeof import('./emdash-main-bridge'), 'broadcastDeviceSessionHostEvent'> | null
  onSessionpageSessionLive: (agentUserId: string, sessionId: string) => void
}) {
  // Notify the local and remote session views once the roster identity is ready.
  // A task can render before provision and roster persistence, so its first share lookup can return null. Notify once when the identity lands instead of polling.
  function sendSessionpageIdentityEvent<T extends object>(event: EventDefinition<T>, payload: T): void {
    sendToWindow(event.name, payload)
    emdashBridge()?.broadcastDeviceSessionHostEvent(event.name, payload)
  }

  onSessionpageAgentProvisioned(({ sessionId, agentUserId, displayName }) => {
    sendSessionpageIdentityEvent(sessionpageAgentProvisionedEvent, { conversationId: sessionId, agentUserId, displayName })
    // The runtime also checks delivery when its own channel comes online.
    // Whichever arrives last, the roster identity or the runtime channel, can now deliver.
    onSessionpageSessionLive(agentUserId, sessionId)
  })

  // A born-in-chat join that failed (or a retry that settled it): the session page shows it as a condition with a retry.
  onSessionpageBirthGroupJoin(({ sessionId, join }) => {
    sendSessionpageIdentityEvent(sessionpageBirthGroupJoinEvent, { conversationId: sessionId, join })
  })

  // A notification write can fail after the name change has committed. Log it without undoing the rename.
  // #6593 Notify the agent after the owner rename has already taken effect.
  function tellRenamedAgentsSession(rename: AgentRenamed): void {
    const { sessionId, agentUserId } = rename
    try {
      deferAgentRenameNotice(rename)
      createLogger('sessionpage/provision').info(
        { sessionId, agentUserId, to: rename.displayName },
        '#6593 agent rename deferred to its session',
      )
    } catch (error: unknown) {
      createLogger('sessionpage/provision').warn(
        { sessionId, agentUserId, error: error instanceof Error ? error.message : String(error) },
        '#6593 agent rename could not be told to its session',
      )
    }
  }

  return { tellRenamedAgentsSession }
}
