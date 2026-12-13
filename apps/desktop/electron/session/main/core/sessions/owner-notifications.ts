import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { fileStoreDirectory, storeFileBytes } from '@gugu/core/local/files/fileSnapshots';
import type { TranscriptMessage, TranscriptTurn } from '@gugu/session-core/acp/client';
import { noteNativeConversationReplies } from './session-conversation-read';
import { readCurrentTurnIdentity } from './session-activity-source';
import { nativePublicationContext } from './native-publication-host';
import { prepareNativePublicationTurn } from './native-publication-turn';
import { appendJournalTurn, journalLinesOf, OWNER_NOTIFICATION_ID } from './session-journal';
import { keyedSerialQueue } from './keyed-serial-queue';

type OwnerNotificationInput = {
  request_id: string; agent_user_id: string; text: string;
  file?: { path: string; name: string; mime_type: string };
};
type Context = { sessionId: string; projectId: string; workspaceId: string };
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** The file as it is now, into this machine's file store: the agent may change or delete its own afterwards. */
async function snapshotFile(input: OwnerNotificationInput): Promise<NonNullable<TranscriptMessage['ownerNotification']>['files']> {
  if (!input.file) return undefined;
  if (!isAbsolute(input.file.path)) throw new Error('owner notification file_path must be absolute');
  const info = await stat(input.file.path);
  if (!info.isFile() || info.size > 25 * 1024 * 1024) throw new Error('owner notification file must be a regular file of at most 25 MiB');
  // A file that changes while it is read fails the read (Node's file Blob), or the store's check of the clone against this sha.
  const blob = await openAsBlob(input.file.path);
  const sha256 = createHash('sha256');
  for await (const chunk of blob.stream()) sha256.update(chunk);
  const bytes = { path: input.file.path, size: blob.size, read: async (offset: number, length: number) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()) };
  const saved = await storeFileBytes(fileStoreDirectory(resolveGuguHome(process.env)), sha256.digest('hex'), input.file.name, input.file.mime_type, bytes);
  return [{ path: saved.file_path, name: input.file.name, mimeType: input.file.mime_type, sizeBytes: saved.size_bytes, sha256: saved.sha256 }];
}

// One session's notifications commit one after another: the retry of a request finds the first one written.
const serially = keyedSerialQueue();

const notificationOf = (turn: TranscriptTurn) => {
  const item = turn.items[0];
  return item?.kind === 'message' ? item.ownerNotification : undefined;
};

/**
 * The host supplies the caller coordinates and revalidates identity immediately before committing. The notification
 * is a turn of the session's journal (the timeline reads it there, among the agent's turns by time); its request id
 * names it, so a retry finds it.
 */
export async function commitOwnerNotification(context: Context, input: OwnerNotificationInput, beforeCommit: () => Promise<void>, signal?: AbortSignal) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.request_id)
    || typeof input.text !== 'string' || (!input.text.trim() && !input.file)) throw new Error('Invalid owner notification');
  const row = db.select().from(sessions).where(and(eq(sessions.id, context.sessionId), eq(sessions.projectId, context.projectId))).get();
  if (!row || row.archivedAt || row.workspaceId !== context.workspaceId) throw new Error('The sending native session is missing, archived, or no longer bound to this workspace');
  if (row.runtime !== 'acp') throw new Error('This PTY session does not support native owner notifications. This message was not delivered to your owner.');
  const sourceId = `${OWNER_NOTIFICATION_ID}${input.request_id}`;
  const requestHash = hash(Buffer.from(JSON.stringify([input.agent_user_id, input.text, input.file?.path, input.file?.name, input.file?.mime_type])));
  const receipt = (files: NonNullable<TranscriptMessage['ownerNotification']>['files']) =>
    ({ status: 'sent' as const, message_id: input.request_id, session_id: context.sessionId, ...(files?.[0] ? { file_name: files[0].name } : {}) });
  return serially(context.sessionId, async () => {
    signal?.throwIfAborted();
    await beforeCommit();
    const existing = [...(await journalLinesOf(context.sessionId, id => id === sourceId)).values()][0]?.turn;
    if (existing) {
      const previous = notificationOf(existing);
      if (previous?.requestHash !== requestHash) throw new Error('Owner notification request_id was already committed with different content');
      return receipt(previous.files);
    }
    const sourceTurnId = await readCurrentTurnIdentity(context.sessionId);
    const files = input.file ? await snapshotFile(input) : undefined;
    await beforeCommit();
    signal?.throwIfAborted();
    const publication = await nativePublicationContext(context.sessionId, true);
    if (publication && publication.agentUserId !== input.agent_user_id) throw new Error('Owner notification identity changed before publication');
    const at = Date.now();
    const prepared = prepareNativePublicationTurn({ sessionId: context.sessionId, rowId: sourceId, source: 'live', context: publication, turn: { id: sourceId, seq: 0, initiator: 'agent', trigger: { kind: 'agent' }, startedAt: at, endedAt: at,
      outcome: { kind: 'done' }, items: [{ kind: 'message', id: `${sourceId}:message:${input.request_id}`, seq: 0, role: 'assistant',
        text: input.text || files![0]!.name, at, ownerNotification: { requestId: input.request_id, requestHash, ...(sourceTurnId ? { sourceTurnId } : {}), ...(files ? { files } : {}) } }] } }, db);
    const publish = db.transaction(tx => {
      const current = tx.select().from(sessions).where(eq(sessions.id, context.sessionId)).get();
      if (!current || current.archivedAt || current.projectId !== context.projectId || current.workspaceId !== context.workspaceId) throw new Error('The sending session changed before the owner notification committed');
      prepared.commit(tx);
      return noteNativeConversationReplies(context.sessionId, prepared.turn, prepared.turn, tx);
    });
    await appendJournalTurn(context.sessionId, prepared.turn);
    publish?.();
    return receipt(files);
  });
}

/** Notification snapshots are authorized by their actual durable session message, not by arbitrary paths. */
export async function ownerNotificationFile(sessionId: string, path: string): Promise<boolean> {
  const sent = await journalLinesOf(sessionId, id => id.startsWith(OWNER_NOTIFICATION_ID));
  return [...sent.values()].some(({ turn }) => notificationOf(turn)?.files?.some(file => file.path === path));
}
