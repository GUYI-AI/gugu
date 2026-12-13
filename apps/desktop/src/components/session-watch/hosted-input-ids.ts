import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read'

/** Native IDs may change at admission; the host carries the original client identity alongside them. */
export function hostedInputIds(hosted: readonly { id: string; clientMessageId?: string }[], turns: readonly TranscriptTurn[]): ReadonlySet<string> {
  const ids = new Set(hosted.flatMap(input => [nativeMessageKey(input.id), ...(input.clientMessageId ? [input.clientMessageId] : [])]))
  for (const turn of turns) for (const item of turn.items) {
    if (item.kind === 'message' && item.role === 'user') {
      ids.add(nativeMessageKey(item.id))
      if (typeof item._meta?.guguClientMessageId === 'string') ids.add(item._meta.guguClientMessageId)
    }
  }
  return ids
}
