import { enqueueSessionInput, sessionInputOutboxAvailable } from '@/lib/outbox/kinds/sessionInput'
import { machineRegistry } from '@renderer/lib/machine-routing'
import { machineLinkState } from '@renderer/lib/machine-clients'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import type { AcpChatStore, AcpPromptAttachment } from './acp-chat-store'
import { sessionInputBaseline } from '@/lib/pendingSessionInput'

export function canQueueNativeInput(store: AcpChatStore): boolean {
  const machine = machineRegistry.machineOf(store.runtimeSessionId)
  return machine !== null && machineLinkState(machine) !== 'open'
}

/**
 * The one send path of a task page (custody chain): the sender's outbox holds the input until the host's
 * session_pending accepts it, then the host row is its only owner and the host sends it: now when the agent is idle,
 * else from the queue above the composer when it next is. A side chat sends to its fork entry by its own id.
 * A failure throws; the store's `submitPrompt` says it and its caller keeps the words.
 */
export async function sendThroughCustody(store: AcpChatStore, text: string, attachments: readonly AcpPromptAttachment[], annotations: readonly TurnAnnotation[] = [], id?: string): Promise<void> {
  if (!sessionInputOutboxAvailable()) throw new Error('Task input needs a signed-in account')
  const transcript = store.chatState.transcript.state
  const turns = [...transcript.committedTurns, ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : [])]
  // Where its copy is drawn until the host holds it: in the queue if the agent works, else in the conversation.
  await enqueueSessionInput({ deviceId: machineRegistry.machineOf(store.runtimeSessionId), sessionId: store.runtimeSessionId, text,
    queued: store.affordances.isWorking, ...(id ? { id } : {}), ...sessionInputBaseline(turns),
    ...(attachments.length ? { attachments: attachments.map(attachment => attachment.ref) } : {}),
    ...(annotations.length ? { annotations: [...annotations] } : {}) })
}
