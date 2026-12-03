import { isDeepStrictEqual } from 'node:util';
import type { InputAdmissionPayload } from './input-admission';

type StoredInput = { id: string; sessionId: string; sender: string; content: string; metadata: string | null };
export type CreationCustodyEvidence = 'absent' | 'custody' | 'conflict' | 'unavailable';

/** Call only with an actual local DB row. A renderer reply or provider message id is not this evidence.
 * Custody includes queued/failed/unknown execution: it proves ownership, never successful execution.
 * Owner/device/request/DM/manifest scope must already be checked against the host journal.
 */
export function inspectCreationInputCustody(expected: InputAdmissionPayload, row: StoredInput | undefined): CreationCustodyEvidence {
  if (!expected.clientMessageId?.trim()) return 'conflict';
  if (row === undefined) return 'absent';
  if (row.id !== expected.clientMessageId || row.sessionId !== expected.conversationId || row.sender !== 'user') return 'conflict';
  let metadata: unknown;
  try { metadata = row.metadata ? JSON.parse(row.metadata) : null; } catch { return 'unavailable'; }
  if (!metadata || typeof metadata !== 'object') return 'unavailable';
  const value = metadata as Record<string, unknown>;
  if (value.kind !== 'ordinary-message' && value.kind !== 'session-direct') return 'conflict';
  // ACP pending rows have no state in message metadata; their body is committed with the queue row.
  if (value.state !== undefined && (typeof value.state !== 'string'
    || !['queued', 'dispatching', 'accepted', 'failed', 'outcome-unknown'].includes(value.state))) return 'unavailable';
  const delivery = value.delivery && typeof value.delivery === 'object' ? value.delivery as Record<string, unknown> : {};
  const original = value.sourceInput === undefined
    ? { text: row.content, files: delivery.files, attachments: delivery.attachments }
    : value.sourceInput;
  if (!original || typeof original !== 'object') return 'unavailable';
  const source = original as Record<string, unknown>;
  if (typeof source.text !== 'string') return 'unavailable';
  return source.text.trim() === expected.text.trim()
    && isDeepStrictEqual(source.files ?? [], expected.files ?? [])
    && isDeepStrictEqual(source.attachments ?? [], expected.attachments ?? [])
    && delivery.steerIfBusy === expected.steerIfBusy ? 'custody' : 'conflict';
}
