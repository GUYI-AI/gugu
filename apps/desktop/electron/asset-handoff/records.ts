import type { TranscriptTurn } from '@gugu/session-core/acp'
import { redactContentSecrets, redactSecrets } from '@gugu/session-shared/logger'

type RecordLine = { role: 'user' | 'assistant'; text: string }
type Selection = { ok: true; records: RecordLine[] } | { ok: false; reason: 'empty' | 'stale' | 'too_large' | 'sensitive' }
const limit = 1_048_576

function isOwnerTurn(turn: TranscriptTurn): boolean {
  if (turn.initiator !== 'user' || turn.ahead || (turn.trigger && turn.trigger.kind !== 'owner')) return false
  return !turn.items.some(item => item.kind === 'message' &&
    (item.ownerNotification || /<gugu_(?:delivery|platform|chat_context)\b/i.test(item.text)))
}

/** Only the consenting account's own conversation. Forwarded messages (including whispers),
 * scheduled activity and their replies, tool inputs/results, private thoughts, attachments,
 * and provider metadata are outside this scope. Reject a partial or sensitive export whole. */
export function workRecords(snapshot: {
  turns: TranscriptTurn[]; hasOlder: boolean; olderLost?: boolean; runtime?: { generating: boolean }
}): Selection {
  if (snapshot.olderLost || snapshot.runtime?.generating) return { ok: false, reason: 'stale' }
  if (snapshot.hasOlder) return { ok: false, reason: 'too_large' }
  const records: RecordLine[] = []
  let bytes = 2
  for (const turn of snapshot.turns) {
    if (!isOwnerTurn(turn)) continue
    for (const item of turn.items) {
      if (item.kind !== 'message' || !item.text.trim()) continue
      if (item.held) return { ok: false, reason: 'stale' }
      const { role, text } = item
      // Match jsonb::text, including the spaces Postgres inserts after each comma and colon.
      bytes += (records.length ? 2 : 0) + Buffer.byteLength(JSON.stringify({ role, text })) + 3
      if (bytes > limit) return { ok: false, reason: 'too_large' }
      if (redactSecrets(text) !== text || redactContentSecrets(text) !== text ||
          /\b(?:bearer\s+\S+|[0-9a-f]{64})\b|-----BEGIN|\b\w+:\/\/[^\s/]+:[^\s/]+@|(?:密码|密钥|口令)\s*[：:=]/i.test(text)) {
        return { ok: false, reason: 'sensitive' }
      }
      records.push({ role, text })
    }
  }
  return records.length ? { ok: true, records } : { ok: false, reason: 'empty' }
}
