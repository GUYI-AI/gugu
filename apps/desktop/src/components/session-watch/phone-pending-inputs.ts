import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { PendingPrompt } from '@gugu/session-chat-ui'
import { projectSessionPendingInput } from '@/lib/pendingSessionInput'
import type { HostPendingRow, SessionInput } from '@/lib/sessionInput'

/** This sender's own inputs, each until its host holds it (`projectSessionPendingInput`). Another client's input is drawn
 * from its host's row: by the timeline on a host that draws them (`hostEmitsInserts`), else by `hostRowPrompts`. */
export function projectPhonePendingInputs(previous: readonly PendingPrompt[], sender: readonly SessionInput[],
  host: readonly HostPendingRow[], turns: readonly TranscriptTurn[], emitsInserts: boolean, atRest = false): PendingPrompt[] {
  const ids = new Set([...previous.map(input => input.id), ...sender.filter(input => input.queued === false).map(input => input.id)])
  return [...ids].flatMap(id => {
    const prompt = projectSessionPendingInput(previous.find(input => input.id === id) ?? null, sender.filter(input => input.id === id), host, turns, emitsInserts, atRest)
    return prompt ? [prompt] : []
  })
}
