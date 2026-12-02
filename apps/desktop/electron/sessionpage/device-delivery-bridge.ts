// What the main process keeps on an agent's session for its next turn goes through here, the one sessionpage module that
// reaches the session store's deferred messages: the delivery bridge's group-rules notices (GUYI-AI/gugu-dev#1992) and the
// rename notice (#6593). The main process passes only its own hooks.
import { deferToSession, withDeferredMessagesBeforeAdmission } from '../session/main/core/sessions/session-deferred-messages'
import { tellAgentItWasRenamed, type AgentRenamed } from './agent-rename-notice'
import { createSessionpageDeliveryBridge } from './session-injection'

type DeliveryBridgeOptions = NonNullable<Parameters<typeof createSessionpageDeliveryBridge>[1]>

export function createDeviceDeliveryBridge(
  localDelivery: Parameters<typeof createSessionpageDeliveryBridge>[0],
  options: Omit<DeliveryBridgeOptions, 'deferToSession'>,
): ReturnType<typeof createSessionpageDeliveryBridge> {
  return createSessionpageDeliveryBridge(localDelivery, { ...options, deferToSession })
}

/** A terminal session's injection puts what waits for its next turn ahead of the message (the router's `withDeferredMessages`). */
export const withDeferredMessagesBeforeTerminalInput = withDeferredMessagesBeforeAdmission

/** #6593 Tell a renamed agent its new name with its next turn (`tellAgentItWasRenamed`). */
export function deferAgentRenameNotice(rename: AgentRenamed): void {
  tellAgentItWasRenamed(deferToSession, rename)
}
