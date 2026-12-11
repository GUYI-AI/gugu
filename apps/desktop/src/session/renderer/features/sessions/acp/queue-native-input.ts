import { enqueueSessionInput, sessionInputOutboxAvailable } from '@/lib/outbox/kinds/sessionInput'
import { machineRegistry } from '@renderer/lib/machine-routing'
import { machineLinkState } from '@renderer/lib/machine-clients'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { CONTEXT_COMMAND } from '@gugu/session-core/acp/commands'
import type { AcpChatStore, AcpPromptAttachment } from './acp-chat-store'
import { sessionInputBaseline } from '@/lib/pendingSessionInput'

export function canQueueNativeInput(store: AcpChatStore): boolean {
  const machine = machineRegistry.machineOf(store.runtimeSessionId)
  return machine !== null && machineLinkState(machine) !== 'open'
}

/**
 * The one send path of a task page (custody chain): the sender's outbox holds the input until the host's
 * session_pending accepts it, then the host row is its only owner and the host sends it: now when the agent is idle;
 * while it works, inserted (`insert`: into the running turn, or that turn stops first; the host decides) or else from
 * the queue above the composer when it next is idle. A side chat sends to its fork entry by its own id.
 * A failure throws; the store's `submitPrompt` says it and its caller keeps the words.
 */
export async function sendThroughCustody(store: AcpChatStore, text: string, attachments: readonly AcpPromptAttachment[], annotations: readonly TurnAnnotation[] = [], insert = false, onAccepted?: () => void, id?: string): Promise<void> {
  if (!sessionInputOutboxAvailable()) throw new Error('Task input needs a signed-in account')
  const transcript = store.chatState.transcript.state
  const turns = [...transcript.committedTurns, ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : [])]
  // Where its copy is drawn until the host holds it: in the queue if it waits for the agent, else in the conversation.
  const working = store.affordances.isWorking
  await enqueueSessionInput({ deviceId: machineRegistry.machineOf(store.runtimeSessionId), sessionId: store.runtimeSessionId, text,
    queued: working && (!insert || CONTEXT_COMMAND.test(text)), ...(working && insert ? { steerIfBusy: true as const } : {}), ...(id ? { id } : {}), ...sessionInputBaseline(turns),
    ...(attachments.length ? { attachments: attachments.map(attachment => attachment.ref) } : {}),
    ...(annotations.length ? { annotations: [...annotations] } : {}) }, onAccepted)
}
