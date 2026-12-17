import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { Receipt, Seq, SerializedError } from '@gugu/core/local/session-life/types';
import { db, type DrizzleTx } from '@main/db/client';
import { messages, sessionPending, sessionPendingSource, sessions } from '@main/db/schema';
import type { LifeStore } from './session-life';
import { pendingView, revisedDelivery, stoppedDelivery, type PendingRow, type PendingSource, type PendingTurn } from './session-life-adapter';
import { queueNativeInput, type NativePublicationContext } from './native-publication-journal';
import { upgradeStoredTurnFiles } from '@gugu/core/shared/ui/fileLinkLines';

interface PendingMetadata {
  kind: string;
  delivery?: PendingRow['message']['delivery'];
  sources?: PendingSource[];
  turn?: PendingTurn;
}

interface PendingInput {
  readonly sessionId: string;
  readonly text: string;
  readonly delivery?: PendingRow['message']['delivery'];
  readonly sources?: readonly PendingSource[];
  readonly turn?: PendingTurn;
  // Keep the durable rejection visible to its caller, while excluding it from provider admission.
  readonly failure?: SerializedError; // Durable and visible, excluded from provider admission.
  readonly personalPublication?: NativePublicationContext;
}
export type EnqueuePending = PendingInput & (
  | { readonly kind: 'inbox-batch'; readonly sources: readonly PendingSource[]; readonly messageId?: never }
  | { readonly kind: 'ordinary' | 'session-direct'; readonly messageId: string }
);

function metadata(raw: string | null): PendingMetadata {
  return raw ? JSON.parse(raw) as PendingMetadata : { kind: 'ordinary-message' };
}

function pendingRow(row: { pending: typeof sessionPending.$inferSelect; message: typeof messages.$inferSelect }): PendingRow {
  const meta = metadata(row.message.metadata);
  // A row stored before files were linked in the words keeps them in its delivery: read as one written today.
  const { text, ...delivery } = upgradeStoredTurnFiles({ ...meta.delivery, text: row.message.content });
  return { seq: row.pending.seq as Seq, sessionId: row.pending.sessionId, sentAt: Date.parse(row.pending.enqueuedAt.includes('T') ? row.pending.enqueuedAt : `${row.pending.enqueuedAt.replace(' ', 'T')}Z`), // SQLite's default is UTC without a zone (rows the migration moved)
      kind: row.pending.kind, state: row.pending.state,
    failure: row.pending.failure ? JSON.parse(row.pending.failure) as SerializedError : null,
    message: { id: row.message.id, text,
      ...(row.pending.kind === 'session-direct' ? { kind: 'session-direct' as const } : {}),
      ...(meta.delivery ? { delivery: delivery as NonNullable<PendingMetadata['delivery']> } : {}) }, sources: meta.sources ?? [], turn: meta.turn ?? { kind: 'prompt' } };
}

function readPending(sessionId: string, seq: Seq): PendingRow {
  const row = db.select({ pending: sessionPending, message: messages }).from(sessionPending)
    .innerJoin(messages, eq(messages.id, sessionPending.messageId))
    .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.seq, seq))).get();
  if (!row) throw new Error(`Pending message ${seq} does not belong to session ${sessionId}`);
  return pendingRow(row);
}

type EnqueueReceipt = { inserted: boolean; seq: Seq; state: Receipt['state'] };

function findPendingLocalMessage(tx: DrizzleTx, input: EnqueuePending): EnqueueReceipt | null {
  if (input.kind === 'inbox-batch') return null;
  const existing = tx.select({ pending: sessionPending, message: messages }).from(sessionPending).innerJoin(messages, eq(messages.id, sessionPending.messageId))
    .where(and(eq(sessionPending.sessionId, input.sessionId), eq(sessionPending.messageId, input.messageId))).get();
  if (!existing) return null;
  if (existing.message.content !== input.text || existing.message.sender !== 'user') throw new Error(`Message ${input.messageId} conflicts with its persisted content`);
  return { inserted: false, seq: existing.pending.seq as Seq, state: existing.pending.state };
}

function findPendingSourceBatch(tx: DrizzleTx, input: EnqueuePending): EnqueueReceipt | null {
  const ids = input.sources?.map(source => source.row.id) ?? [];
  if (ids.length !== new Set(ids).size) throw new Error('An inbox batch repeats a source message');
  if (!ids.length) return null;
  const claimed = tx.select({ seq: sessionPendingSource.seq }).from(sessionPendingSource)
    .where(and(eq(sessionPendingSource.sessionId, input.sessionId), inArray(sessionPendingSource.sourceMessageId, ids))).all();
  const first = claimed.at(0);
  if (!first) return null;
  const owner = tx.select({ state: sessionPending.state, settledAt: sessionPending.settledAt, body: messages.metadata }).from(sessionPending)
    .leftJoin(messages, eq(messages.id, sessionPending.messageId)).where(eq(sessionPending.seq, first.seq)).get();
  if (!owner) throw new Error('Source membership has no pending owner');
  const members = tx.select({ id: sessionPendingSource.sourceMessageId }).from(sessionPendingSource)
    .where(eq(sessionPendingSource.seq, first.seq)).all().length;
  const oneOwner = claimed.length === ids.length && claimed.every(row => row.seq === first.seq);
  // An exact replay of the frozen batch is a duplicate, including when the reader refetches. So is part of a batch the
  // agent already took whose read marker did not land for every member (a grouped send whose second file's marker
  // failed): that pull comes back to the accepted row, which retries its own frozen receipts and never dispatches again.
  const unreadPartOfAccepted = oneOwner && owner.state === 'accepted' && owner.settledAt === null && ids.length < members;
  if (!oneOwner || (members !== ids.length && !unreadPartOfAccepted)) {
    throw new Error(`Inbox batch overlaps claimed sources for session ${input.sessionId}`);
  }
  const frozen = metadata(owner.body).sources ?? [];
  if ((input.sources ?? []).some(source => frozen.find(member => member.row.id === source.row.id)?.row.content !== source.row.content))
    throw new Error(`Inbox source for session ${input.sessionId} conflicts with its persisted content`);
  return { inserted: false, seq: first.seq as Seq, state: owner.state };
}

/** Insert the body, queue row and frozen source membership in one transaction. */
export function enqueuePending(input: EnqueuePending): EnqueueReceipt {
  return db.transaction(tx => {
    const existing = findPendingLocalMessage(tx, input) ?? findPendingSourceBatch(tx, input);
    if (existing) return existing;
    const messageId = input.kind === 'inbox-batch' ? randomUUID() : input.messageId; // A cloud source ID is never a local row ID.
    const existingMessage = tx.select().from(messages).where(eq(messages.id, messageId)).get();
    if (existingMessage && (existingMessage.sessionId !== input.sessionId || existingMessage.content !== input.text || existingMessage.sender !== 'user'))
      throw new Error(`Message ${input.messageId} conflicts with its persisted content`);
    if (!existingMessage) tx.insert(messages).values({ id: messageId, sessionId: input.sessionId, content: input.text, sender: 'user',
      metadata: JSON.stringify({ kind: input.kind === 'ordinary' ? 'ordinary-message' : input.kind,
        delivery: input.delivery, sources: input.sources, turn: input.turn }) }).run();
    const outcome: Pick<typeof sessionPending.$inferInsert, 'state' | 'failure' | 'settledAt'> = input.failure
      ? { state: 'failed', failure: JSON.stringify(input.failure), settledAt: new Date().toISOString() }
      : { state: 'queued', failure: null, settledAt: null };
    const pending = tx.insert(sessionPending).values({ sessionId: input.sessionId, messageId, kind: input.kind,
      ...outcome, enqueuedAt: new Date().toISOString() }).returning().get();
    for (const source of input.sources ?? []) tx.insert(sessionPendingSource).values({ seq: pending.seq, sessionId: input.sessionId, sourceMessageId: source.row.id }).run();
    // The caller already judged the input personal (nativePersonalInputContext, creation turns): its context is the one judgement.
    if (input.personalPublication && !input.failure) queueNativeInput(input.personalPublication, input.sessionId, messageId, pending.enqueuedAt, tx);
    return { inserted: true, seq: pending.seq as Seq, state: pending.state };
  }, { behavior: 'immediate' });
}

/** Claimed sources, with whether their row is open. Exclude accepted rows still awaiting a read marker:
 * the reader may refetch the exact batch and retry the marker. Other frozen batches must never overlap. */
export function claimedSessionSources(sessionId: string, sourceMessageIds: readonly string[]): ReadonlyMap<string, boolean> {
  if (!sourceMessageIds.length) return new Map();
  return new Map(db.select({ id: sessionPendingSource.sourceMessageId, state: sessionPending.state, settledAt: sessionPending.settledAt })
    .from(sessionPendingSource).innerJoin(sessionPending, eq(sessionPending.seq, sessionPendingSource.seq))
    .where(and(eq(sessionPendingSource.sessionId, sessionId), inArray(sessionPendingSource.sourceMessageId, [...sourceMessageIds]))).all()
    .filter(row => row.state !== 'accepted' || row.settledAt !== null)
    .map(row => [row.id, row.state === 'queued' || row.state === 'dispatching']));
}

export function lifeSessions(): readonly string[] {
  return db.select({ id: sessions.id }).from(sessions).all().map(row => row.id);
}

/** Queued and dispatching seqs of Life sessions that hold any (of one session when given), in one read: idle sessions cost nothing (#3340). */
export function lifePending(sessionId?: string): Map<string, { queued: Seq[]; dispatching: Seq[] }> {
  const pending = new Map<string, { queued: Seq[]; dispatching: Seq[] }>();
  for (const row of db.select({ sessionId: sessionPending.sessionId, seq: sessionPending.seq, state: sessionPending.state }).from(sessionPending)
    .innerJoin(sessions, eq(sessions.id, sessionPending.sessionId))
    .where(and(sessionId === undefined ? undefined : eq(sessionPending.sessionId, sessionId), inArray(sessionPending.state, ['queued', 'dispatching'])))
    .orderBy(asc(sessionPending.seq)).all()) {
    const entry = pending.get(row.sessionId) ?? pending.set(row.sessionId, { queued: [], dispatching: [] }).get(row.sessionId)!;
    (row.state === 'queued' ? entry.queued : entry.dispatching).push(row.seq as Seq);
  }
  return pending;
}

export function sessionRuntimeOf(sessionId: string): string | null {
  const row = db.select({ runtime: sessions.runtime }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) throw new Error(`Session ${sessionId} not found`);
  return row.runtime;
}

/** Whether this id is a persisted ACP session: only its timeline draws the messages the host places (`live-feed.ts`). */
export function isAcpSession(sessionId: string): boolean {
  return db.select({ runtime: sessions.runtime }).from(sessions).where(eq(sessions.id, sessionId)).get()?.runtime === 'acp';
}

/** Whether this id is a persisted session (Life runs every one), not a side chat or a plain terminal. */
export function isLifeSession(sessionId: string): boolean {
  return db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get() !== undefined;
}

function disarmStoppedInsert(tx: DrizzleTx, sessionId: string, seq: Seq, receipt: Receipt): void {
  if (receipt.state !== 'queued' || !receipt.disarmInsert) return;
  const row = tx.select({ id: messages.id, metadata: messages.metadata }).from(sessionPending)
    .innerJoin(messages, eq(messages.id, sessionPending.messageId))
    .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.seq, seq))).get()!;
  const meta = metadata(row.metadata);
  tx.update(messages).set({ metadata: JSON.stringify({ ...meta, delivery: stoppedDelivery(meta.delivery) }) })
    .where(eq(messages.id, row.id)).run();
}

export const lifeStore: LifeStore = {
  read(sessionId) {
    const row = db.select({ archivedAt: sessions.archivedAt, hold: sessions.lifeHold, providerSessionId: sessions.providerSessionId, config: sessions.config })
      .from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!row) throw new Error(`Session ${sessionId} not found`);
    return { archived: row.archivedAt !== null, hold: row.hold, resumes: !!(row.providerSessionId || (row.config?.type === 'acp' && row.config.forkFromProviderSessionId)) };
  },
  pending(sessionId) {
    return pendingView(db.select({ pending: sessionPending, message: messages }).from(sessionPending).innerJoin(messages, eq(messages.id, sessionPending.messageId))
      .where(and(eq(sessionPending.sessionId, sessionId), inArray(sessionPending.state, ['queued', 'dispatching'])))
      .orderBy(asc(sessionPending.seq)).all().map(pendingRow));
  },
  row: readPending,
  enqueue: enqueuePending,
  unaccepted(sessionId) {
    return db.select({ pending: sessionPending, message: messages }).from(sessionPending).innerJoin(messages, eq(messages.id, sessionPending.messageId))
      .where(and(eq(sessionPending.sessionId, sessionId), inArray(sessionPending.state, ['queued', 'dispatching', 'failed', 'unknown'])))
      .orderBy(asc(sessionPending.seq)).all().map(pendingRow);
  },
  reviseQueued(sessionId, revision) {
    return db.transaction(tx => {
      const ids = revision.kind === 'order' ? revision.messageIds : [revision.messageId];
      const rows = tx.select({ pending: sessionPending, message: messages }).from(sessionPending).innerJoin(messages, eq(messages.id, sessionPending.messageId))
        .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.state, 'queued'), inArray(sessionPending.messageId, [...ids])))
        .orderBy(asc(sessionPending.seq)).all();
      if (rows.length !== ids.length) return false;
      if (revision.kind === 'order') {
        // Only the slots trade owners; a user stop follows the message ID.
        const slots = rows.map(row => row.pending.seq);
        tx.delete(sessionPending).where(inArray(sessionPending.seq, slots)).run();
        revision.messageIds.forEach((id, index) => tx.insert(sessionPending).values({ ...rows.find(row => row.message.id === id)!.pending, seq: slots[index]! }).run());
        return true;
      }
      const meta = metadata(rows[0]!.message.metadata);
      tx.update(messages).set({ ...(revision.kind === 'text' ? { content: revision.text } : {}),
        metadata: JSON.stringify({ ...meta, delivery: revisedDelivery(meta.delivery, revision) }) })
        .where(eq(messages.id, rows[0]!.message.id)).run();
      return true;
    });
  },
  commit(sessionId, effects) {
    db.transaction(tx => {
      for (const effect of effects) {
        if (effect.e === 'write-hold') tx.update(sessions).set({ lifeHold: effect.hold }).where(eq(sessions.id, sessionId)).run();
        if (effect.e === 'delete-row') {
          const pending = tx.select({ messageId: sessionPending.messageId }).from(sessionPending)
            .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.seq, effect.seq))).get();
          if (!pending) throw new Error(`Discard ${effect.seq} has no pending row`);
          // The message goes, and its row with it (foreign key): nothing is left to draw or send.
          tx.delete(messages).where(eq(messages.id, pending.messageId)).run();
          // Creation turns are all queued together and re-admitted from this list while it stands: a discarded one must not come back.
          const row = tx.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
          if (row?.config?.type === 'acp' && row.config.initialQueue) {
            const { initialQueue: _gone, ...config } = row.config;
            tx.update(sessions).set({ config }).where(eq(sessions.id, sessionId)).run();
          }
        }
        if (effect.e === 'write-receipt') {
          const receipt = effect.receipt;
          disarmStoppedInsert(tx, sessionId, effect.seq, receipt);
          const changed = tx.update(sessionPending).set({ state: receipt.state,
            attempt: receipt.state === 'dispatching' ? receipt.attempt : null,
            nativeReceiptId: receipt.state === 'accepted' ? receipt.nativeReceiptId : null,
            // A dispatching row keeps the loss it went back to the queue with (#552: its second loss fails it).
            ...(receipt.state === 'dispatching' ? {} : { failure: receipt.state === 'failed' ? JSON.stringify(receipt.cause)
              : receipt.state === 'unknown' && receipt.cause ? JSON.stringify(receipt.cause)
              : receipt.state === 'queued' && receipt.channelLost ? JSON.stringify(receipt.channelLost) : null }),
            enqueuedAt: effect.resentAt,
            settledAt: receipt.state === 'failed' || receipt.state === 'unknown' ? new Date().toISOString() : null,
          }).where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.seq, effect.seq))).run();
          if (changed.changes !== 1) throw new Error(`Receipt ${effect.seq} has no pending row`);
        }
      }
    }, { behavior: 'immediate' });
  },
  claim(sessionId) {
    return db.update(sessionPending).set({ state: 'unknown', attempt: null, settledAt: new Date().toISOString() })
      .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.state, 'dispatching')))
      .returning({ seq: sessionPending.seq }).all().map(row => row.seq as Seq);
  },
  acceptedUnsettled(sessionId) {
    return db.select({ seq: sessionPending.seq }).from(sessionPending)
      .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.state, 'accepted'), isNull(sessionPending.settledAt)))
      .orderBy(asc(sessionPending.seq)).all().map(row => row.seq as Seq);
  },
  settleRead(sessionId, seq) {
    db.update(sessionPending).set({ settledAt: new Date().toISOString() })
      .where(and(eq(sessionPending.sessionId, sessionId), eq(sessionPending.seq, seq), eq(sessionPending.state, 'accepted'))).run();
  },
  // Only a side chat (memory store) is ever removed: a persisted task is archived, never deleted.
  remove(sessionId) { throw new Error(`Session ${sessionId} is a task; it is archived, never removed`); },
};
