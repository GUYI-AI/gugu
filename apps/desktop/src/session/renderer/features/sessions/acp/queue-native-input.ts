import { enqueueSessionInput, queuedSessionInputs, releaseQueuedSessionInput, sessionInputOutboxAvailable } from '@/lib/outbox/kinds/sessionInput'
import { machineRegistry } from '@renderer/lib/machine-routing'
import { machineLinkState } from '@renderer/lib/machine-clients'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import type { AcpChatStore, AcpPromptAttachment } from './acp-chat-store'
import { sessionInputBaseline } from '@/lib/pendingSessionInput'
import { sessionLifeView } from '../stores/session-life-views'

export function canQueueNativeInput(store: AcpChatStore): boolean {
  const machine = machineRegistry.machineOf(store.runtimeSessionId)
  return machine !== null && machineLinkState(machine) !== 'open'
}

/**
 * The one send path of a task page (custody chain): the sender's outbox holds the input until the host's
 * session_pending accepts it, then the host row is its only owner. A side chat sends to its fork entry by its own id.
 * A failure throws; the store's `submitPrompt` says it and its caller keeps the words.
 */
export async function sendThroughCustody(store: AcpChatStore, text: string, attachments: readonly AcpPromptAttachment[], annotations: readonly TurnAnnotation[] = []): Promise<void> {
  if (!sessionInputOutboxAvailable()) throw new Error('Task input needs a signed-in account')
  const transcript = store.chatState.transcript.state
  const turns = [...transcript.committedTurns, ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : [])]
  const queued = store.affordances.isWorking
  const afterInputId = store.chatState.session.state.pendingPrompt?.id
  const input = await enqueueSessionInput({ deviceId: machineRegistry.machineOf(store.runtimeSessionId), sessionId: store.runtimeSessionId, text,
    composer: true, queued, ...(queued ? { sendQueue: { order: Date.now(), ...(afterInputId ? { afterInputId } : {}) } } : {}), ...sessionInputBaseline(turns),
    ...(attachments.length ? { attachments: attachments.map(attachment => attachment.ref) } : {}),
    ...(annotations.length ? { annotations: [...annotations] } : {}) })
  // A person sending to a chat that isn't running is what starts it again: their send releases the head of its held
  // queue (the idle observer only releases into a running session and never starts one). Not running: stopped by the
  // person, a turn that stopped or errored, or no session at all (parked, or its turn ended with the app).
  const lastOutcome = store.session?.sessionState.current().lastTurnOutcome
  const notRunning = !store.session || lastOutcome === 'stopped' || lastOutcome === 'errored'
    || sessionLifeView(store.runtimeSessionId)?.hold === 'user-stop'
  if (!queued && input.sendQueue && notRunning) {
    const first = queuedSessionInputs(store.runtimeSessionId).filter(row => row.sendQueue)
      .sort((a, b) => a.sendQueue!.order - b.sendQueue!.order)[0]
    if (first) await releaseQueuedSessionInput(store.runtimeSessionId, turns, first.id)
  }
}
