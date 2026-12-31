import { and, eq, isNull } from 'drizzle-orm';
import { kvKeyPrefix } from '@main/db/kv-key-prefix';
import { db, type AppDb } from '@main/db/client';
import { kv, sessions } from '@main/db/schema';
import { startNativeConversationPublicationHost } from './native-publication-host';

type InboxDb = Pick<AppDb, 'select' | 'insert'>;
type Target = { sessionId: string; projectId: string };
const PREFIX = 'native-conversation-inbox:';
const listeners = new Set<() => void>();
let activeHost: object | null = null;

/** Written only beside a new live personal turn. Opening/provisioning/replaying a task never requests a DM. */
export function queueNativeConversationInbox(sessionId: string, source: InboxDb): boolean {
  const key = PREFIX + sessionId;
  const existing = source.select({ value: kv.value }).from(kv).where(eq(kv.key, key)).get();
  if (existing) return !JSON.parse(existing.value).chatId;
  const session = source.select({ projectId: sessions.projectId }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!session) throw new Error(`Native inbox session is missing: ${sessionId}`);
  source.insert(kv).values({ key, value: JSON.stringify(session), updatedAt: Date.now() }).onConflictDoNothing().run();
  return true;
}

export function pendingNativeConversationInbox(source: InboxDb = db): Target[] {
  return source.select({ key: kv.key, value: kv.value }).from(kv).where(kvKeyPrefix(PREFIX)).all().flatMap(row => pendingTarget(row, source));
}

/** One session's request, still owed: read by its own key (a retry reads no other row). */
function pendingNativeConversationTarget(sessionId: string, source: InboxDb = db): Target | undefined {
  const row = source.select({ key: kv.key, value: kv.value }).from(kv).where(eq(kv.key, PREFIX + sessionId)).get();
  return row ? pendingTarget(row, source)[0] : undefined;
}

function pendingTarget(row: { key: string; value: string }, source: InboxDb): Target[] {
  const value = JSON.parse(row.value) as { projectId: string; chatId?: string };
  if (typeof value.projectId !== 'string' || !value.projectId || value.chatId !== undefined && (typeof value.chatId !== 'string' || !value.chatId)) throw new Error(`Invalid native inbox request: ${row.key}`);
  const sessionId = row.key.slice(PREFIX.length);
  // An archived task has no address to open; its request stays for when it is unarchived.
  const live = source.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.archivedAt))).get();
  return value.chatId || !live ? [] : [{ sessionId, projectId: value.projectId }];
}

export function publishNativeConversationInbox(): void { for (const listener of listeners) listener(); }

/** Resume only persisted owner-exchange requests, never enumerate agents or derive requests from startup history. */
export function startNativeConversationInboxHost(deps: {
  open(target: Target): Promise<string>;
  publication?: Omit<Parameters<typeof startNativeConversationPublicationHost>[0], 'failed'>;
  failed(error: unknown): void;
}) {
  if (activeHost) throw new Error('Native conversation inbox host is already running');
  const token = {}; activeHost = token;
  const publication = deps.publication ? startNativeConversationPublicationHost({ ...deps.publication, failed: deps.failed }) : undefined;
  let stopped = false;
  const retries = new Map<string, ReturnType<typeof setTimeout>>(); // each failed target retries 15 s after its own failure
  const reported = new Set<string>();
  // Each target opens on its own: one whose session is still binding (up to 15 s) holds back no other target.
  const opening = new Map<string, Promise<void>>();
  const open = async (target: Target): Promise<void> => {
    try {
      const chatId = await deps.open(target);
      if (!chatId) throw new Error(`Native inbox address is empty: ${target.sessionId}`);
      if (stopped) return;
      db.insert(kv).values({ key: PREFIX + target.sessionId, value: JSON.stringify({ projectId: target.projectId, chatId }), updatedAt: Date.now() })
        .onConflictDoUpdate({ target: kv.key, set: { value: JSON.stringify({ projectId: target.projectId, chatId }), updatedAt: Date.now() } }).run();
      reported.delete(target.sessionId);
    } catch (error) {
      if (!reported.has(target.sessionId)) { reported.add(target.sessionId); deps.failed(error); }
      if (!stopped) {
        clearTimeout(retries.get(target.sessionId));
        const retry = setTimeout(() => { retries.delete(target.sessionId); retryOne(target.sessionId); }, 15_000); retry.unref();
        retries.set(target.sessionId, retry);
      }
    }
  };
  const flush = async (): Promise<void> => {
    if (stopped) return;
    for (const target of pendingNativeConversationInbox()) begin(target);
    await Promise.all(opening.values());
  };
  const begin = (target: Target) => {
    if (!opening.has(target.sessionId)) opening.set(target.sessionId, open(target).finally(() => opening.delete(target.sessionId)));
  };
  const retryOne = (sessionId: string) => {
    if (stopped) return;
    try {
      const target = pendingNativeConversationTarget(sessionId);
      if (target) begin(target);
    } catch (error) { deps.failed(error); }
  };
  const kick = () => { void flush().catch(deps.failed); };
  listeners.add(kick);
  kick();
  return { identityChanged: () => publication?.identityChanged(), authRefreshed: () => publication?.authRefreshed(), flush: async () => { await flush(); await publication?.flush(); }, dispose: () => { stopped = true; publication?.dispose(); for (const retry of retries.values()) clearTimeout(retry); listeners.delete(kick); if (activeHost === token) activeHost = null; } };
}
