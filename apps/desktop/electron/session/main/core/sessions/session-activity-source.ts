import { ReplicaState } from '@gugu/session-wire';
import { transcriptTurnSchema, type TranscriptTurn } from '@gugu/session-core/acp';
import { isOwnerTypedInput } from '@gugu/session-core/session-record/personal-conversation';
import { peekAcpRuntimeClient } from '../acp/controller';

/** The session's running turn as the runtime holds it (null: none running); undefined when the runtime is not up. */
export async function readActiveTurn(sessionId: string): Promise<TranscriptTurn | null | undefined> {
  const client = await peekAcpRuntimeClient();
  if (!client) return undefined;
  const replica = new ReplicaState<TranscriptTurn | null>(client.session.state({ sessionId }, 'activeTurn'), { schema: transcriptTurnSchema.nullable() });
  try {
    await replica.ready;
    return replica.current();
  } finally { await replica.dispose(); }
}

/** The exact current panel input, not the owner of a turn or an earlier message from history. */
export function ownerPanelInputOf(turn: TranscriptTurn | null | undefined, owner: string,
  admissionFor: (id: string) => { ownerUserId: string; occurredAt: string } | undefined) {
  if (!turn || turn.outcome || turn.endedAt !== undefined) return null;
  const inputs = turn.items.filter((item): item is Extract<TranscriptTurn['items'][number], { kind: 'message' }> =>
    item.kind === 'message' && item.role === 'user');
  const input = inputs.at(-1);
  if (!input || !inputs.every(isOwnerTypedInput) || !input.text.trim() ||
      typeof input.at !== 'number' || !Number.isFinite(input.at)) return null;
  const id = input._meta?.guguClientMessageId;
  if (typeof id !== 'string' || !id) return null;
  const admission = admissionFor(id);
  if (!admission || admission.ownerUserId !== owner) return null;
  // The journal time is the owner's actual submission, not the later turn start after waiting in queue.
  const at = Date.parse(admission.occurredAt);
  return Number.isFinite(at) && at <= input.at ? { id: `${turn.id}:${id}`, at } : null;
}

export async function readCurrentOwnerPanelInput(sessionId: string, owner: string) {
  const { nativeInputPublication } = await import('./native-publication-journal');
  return ownerPanelInputOf(await readActiveTurn(sessionId), owner, id => nativeInputPublication(sessionId, id));
}

/** Exact runtime turn identity for a host-authored notification; never infer it from a timestamp. */
export async function readCurrentTurnIdentity(sessionId: string): Promise<string | undefined> {
  const client = await peekAcpRuntimeClient();
  if (!client) throw new Error('The sending native runtime is unavailable');
  const replica = new ReplicaState<TranscriptTurn | null>(client.session.state({ sessionId }, 'activeTurn'), { schema: transcriptTurnSchema.nullable() });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([replica.ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The sending native turn could not be read')), 5_000); })]);
    const turn = replica.current();
    return turn && !turn.outcome && turn.endedAt === undefined ? turn.id : undefined;
  } finally { clearTimeout(timer); await replica.dispose(); }
}

