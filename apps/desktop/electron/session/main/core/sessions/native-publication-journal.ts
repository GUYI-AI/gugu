import { subscribeSet } from '@gugu/core/shared/subscribeSet';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { kvKeyPrefix } from '@main/db/kv-key-prefix';
import { db, type AppDb } from '@main/db/client';
import { kv, sessions } from '@main/db/schema';

export type NativePublicationContext = { ownerUserId: string; deviceId: string; agentUserId?: string };
export type NativePublication = NativePublicationContext & {
  id: string; order: number; sessionId: string; projectId: string; occurredAt: string; chatId?: string;
  ack?: { accountRevision: string; already: boolean };
  refused?: true;
  messageAliases?: string[];
};
export type PublicationDb = Pick<AppDb, 'select' | 'insert'>;
const PREFIX = 'native-personal-publication:';
const inputKey = (sessionId: string, inputId: string) => `native-personal-input:${JSON.stringify([sessionId, inputId])}`;
const listeners = new Set<() => void>();

export function readPublicationValue<T>(key: string, source: PublicationDb): T | undefined {
  const row = source.select({ value: kv.value }).from(kv).where(eq(kv.key, key)).get();
  return row ? JSON.parse(row.value) as T : undefined;
}

export function writePublicationValue(key: string, value: unknown, source: PublicationDb): void {
  const record = { key, value: JSON.stringify(value), updatedAt: Date.now() };
  source.insert(kv).values(record).onConflictDoUpdate({ target: kv.key, set: record }).run();
}

/** The caller writes this beside the actual input/transcript admission, in the same SQLite transaction. */
export function queueNativePublication(context: NativePublicationContext, sessionId: string, occurredAt: string, source: PublicationDb, id: string = randomUUID()): NativePublication {
  if (!context.ownerUserId || !context.deviceId || !Number.isFinite(Date.parse(occurredAt))) throw new Error('Invalid native publication admission');
  const session = source.select({ projectId: sessions.projectId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw new Error(`Native publication session is missing: ${sessionId}`);
  const order = (readPublicationValue<number>('native-personal-publication-order', source) ?? 0) + 1;
  if (!Number.isSafeInteger(order)) throw new Error('Native publication admission order is exhausted');
  const entry: NativePublication = { ...context, id, order, sessionId, projectId: session.projectId, occurredAt };
  writePublicationValue('native-personal-publication-order', order, source);
  writePublicationValue(PREFIX + entry.id, entry, source);
  // Runs after the synchronous transaction exits. A rollback leaves no item for the host to send.
  queueMicrotask(() => { for (const listener of listeners) listener(); });
  return entry;
}

export function nativeInputPublication(sessionId: string, inputId: string, source: PublicationDb = db): NativePublication | undefined {
  const id = readPublicationValue<string>(inputKey(sessionId, inputId), source);
  if (!id) return undefined;
  return readNativePublication(id, source);
}

/** The input's stable admission ID is an alias, not a freshly generated ID at transcript settlement. */
export function queueNativeInput(context: NativePublicationContext, sessionId: string, inputId: string, at: string, source: PublicationDb): NativePublication {
  const before = nativeInputPublication(sessionId, inputId, source);
  if (before) {
    if (before.ownerUserId !== context.ownerUserId || before.deviceId !== context.deviceId) throw new Error('Native input publication owner changed');
    return before;
  }
  const entry = queueNativePublication(context, sessionId, at, source);
  writePublicationValue(inputKey(sessionId, inputId), entry.id, source);
  return entry;
}

/** Read the existing admission alias; publication pause state is never stored. */
export function nativePublicationInputId(id: string): string[] {
  return db.select({ key: kv.key }).from(kv).where(and(kvKeyPrefix('native-personal-input:'), eq(kv.value, JSON.stringify(id)))).all()
    .map(row => (JSON.parse(row.key.slice('native-personal-input:'.length)) as [string, string])[1]);
}

export function pendingNativePublications(source: PublicationDb = db): NativePublication[] {
  return source.select({ value: kv.value }).from(kv).where(kvKeyPrefix(PREFIX)).all()
    .map(row => JSON.parse(row.value) as NativePublication).filter(entry => !entry.ack).sort((a, b) => a.order - b.order);
}

export function readNativePublication(id: string, source: PublicationDb = db): NativePublication {
  const entry = readPublicationValue<NativePublication>(PREFIX + id, source);
  if (!entry) throw new Error('Native publication receipt is missing');
  return entry;
}

export function saveNativePublication(entry: NativePublication, source: PublicationDb = db): void {
  const before = readNativePublication(entry.id, source);
  if (before.ownerUserId !== entry.ownerUserId || before.deviceId !== entry.deviceId
    || before.sessionId !== entry.sessionId || before.occurredAt !== entry.occurredAt
    || before.agentUserId && before.agentUserId !== entry.agentUserId || before.chatId && before.chatId !== entry.chatId) {
    throw new Error('Native publication identity changed');
  }
  // A receipt can arrive after the live turn linked its record aliases. Saving the transport result keeps them.
  const ack = entry.ack ?? before.ack;
  writePublicationValue(PREFIX + entry.id, {
    ...entry, ack, refused: ack ? undefined : before.refused, messageAliases: ack ? undefined : before.messageAliases,
  }, source);
}

export function rememberNativePublicationRefusal(id: string): NativePublication {
  const entry = readNativePublication(id);
  if (entry.ack || entry.refused) return entry;
  const refused = { ...entry, refused: true as const };
  writePublicationValue(PREFIX + id, refused, db);
  return refused;
}

export function bindNativePublicationMessage(id: string, aliases: readonly string[], source: PublicationDb): boolean {
  const entry = readNativePublication(id, source);
  if (entry.ack) return false;
  const previous = entry.messageAliases ?? [];
  const next = [...new Set([...previous, ...aliases])];
  if (previous.length === next.length) return false;
  writePublicationValue(PREFIX + id, { ...entry, messageAliases: next }, source);
  return true;
}

export function onNativePublicationQueued(listener: () => void): () => void {
  return subscribeSet(listeners, listener);
}
