import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { projectSessionPendingInput } from '@/lib/pendingSessionInput'
import type { HostPendingRow, SessionInput } from '@/lib/sessionInput'

/** A phone can discover another client's already-sent input in the host queue before seeing its native echo. */
export function projectPhonePendingInputs(previous: readonly PendingPrompt[], sender: readonly SessionInput[],
  host: readonly HostPendingRow[], turns: readonly TranscriptTurn[]): PendingPrompt[] {
  const ordinary = host.filter(input => input.kind === 'ordinary' && !readDeliveryEnvelope(input.text))
  const ids = new Set([...previous.map(input => input.id), ...sender.filter(input => input.queued === false).map(input => input.id),
    ...ordinary.map(input => input.messageId)])
  return [...ids].flatMap(id => {
    const receipt = ordinary.find(input => input.messageId === id)
    const prior: PendingPrompt | null = previous.find(input => input.id === id) ?? (receipt ? { id, text: receipt.text, held: true, ...(receipt.sentAt !== undefined ? { sentAt: receipt.sentAt } : {}),
      delivery: { state: 'sending' as const } } : null)
    if (turns.some(turn => turn.items.some(item => item.kind === 'message' && item.role === 'user' && item._meta?.guguClientMessageId === id))) return []
    const prompt = projectSessionPendingInput(prior, sender.filter(input => input.id === id), host, turns)
    return prompt ? [prompt] : []
  })
}
