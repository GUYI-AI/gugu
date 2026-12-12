import { ReplicaState } from '@gugu/session-wire';
import { transcriptTurnSchema, type TranscriptTurn } from '@gugu/session-core/acp';
import { isOwnerTypedInput } from '@gugu/session-core/session-record/personal-conversation';
import { replySource } from '@gugu/session-core/session-record/reply-process';
import { parseConversationLink } from '@gugu/core/shared/ui/guguLink';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { peekAcpRuntimeClient } from '../acp/controller';

/** A host-observed current input, never a guess from cached history or the last work on a reused agent. */
export function activitySourceOf(turn: TranscriptTurn | null): string | undefined {
  if (!turn || turn.outcome || turn.endedAt !== undefined) return undefined;
  if (turn.items.filter(item => item.kind === 'message' && item.role === 'user').length !== 1) return undefined;
  const facts = replySource(turn);
  const link = facts?.sourceLink ? parseConversationLink(facts.sourceLink) : null;
  return link?.messageId && link.messageId === facts?.messageId?.replace(/^msg:/, '').toLowerCase() ? facts.sourceLink : undefined;
}

export async function readCurrentActivitySource(sessionId: string): Promise<string | undefined> {
  return (await readCurrentActivityInput(sessionId))?.source_link;
}

/** Bounded original input, observed from the active turn rather than a tool's repeated instructions. */
export function activityInputOf(turn: TranscriptTurn | null): { source_link: string; source_message_id: string; source_summary: string } | undefined {
  const source = activitySourceOf(turn);
  if (!source || !turn) return undefined;
  const input = turn.items.find(item => item.kind === 'message' && item.role === 'user');
  if (input?.kind !== 'message') return undefined;
  const body = readDeliveryEnvelope(input.text)?.body ?? '';
  const characters = Array.from(body.replace(/\s+/g, ' ').trim());
  return { source_link: source, source_message_id: parseConversationLink(source)!.messageId!,
    source_summary: characters.slice(0, 200).join('') + (characters.length > 200 ? '…' : '') };
}

export async function readCurrentActivityInput(sessionId: string): Promise<ReturnType<typeof activityInputOf>> {
  const turn = await readActiveTurn(sessionId);
  return turn === undefined ? undefined : activityInputOf(turn);
}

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

