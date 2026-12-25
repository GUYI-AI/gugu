import { asc, eq, sql } from 'drizzle-orm';
import { kvKeyPrefix } from '@main/db/kv-key-prefix';
import { db } from '@main/db/client';
import { kv, projects, sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { sanitizeNavigationSnapshotForRestore, type RestoredSessionState } from './navigation-restore';

const NAMESPACE = 'view-state:';
const FLUSH_DELAY_MS = 1000;

/**
 * View state (③) is written behind: a save lands in `pending` at once, so every read here already sees it, and reaches
 * the database within FLUSH_DELAY_MS in one transaction (typing a search word is one row write, not one per key). The
 * ways out run `flushViewState` first — the cleanup's database phase, a signal (signal-exit) and a crash (process-exit) —
 * so a word typed just before a quit or a SIGTERM is on disk. A lost installation lock does not: the database is another
 * process's by then. SQL that rewrites view-state rows flushes right before its transaction. `value === null` = delete. `at` orders rows by last write:
 * the renderer evicts the oldest of a model over its cap, and the snapshot hands them over in that order.
 */
const pending = new Map<string, { value: string | null; at: number }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let clock = 0;
const stamp = () => (clock = Math.max(clock + 1, Date.now()));

const stagedListeners = new Set<(key: string) => void>();
/** Every view-state write here, as it is staged (the account process recounts its badge on a hide, account-unread.ts). */
export function onViewStateStaged(listener: (key: string) => void): () => void {
  stagedListeners.add(listener);
  return () => { stagedListeners.delete(listener); };
}

/**
 * This device's hides of the account's list rows (`view:<account>/<chat>/hidden` = `{ mark }`, written by the page,
 * useLocalConversationHiding): chat id → mark.
 */
export function listHidesOf(accountId: string): Record<string, string> {
  const prefix = `view:${accountId}/`, suffix = '/hidden', hides: Record<string, string> = {};
  for (const [key, value] of Object.entries(viewStateSnapshot())) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    const mark = (value as { mark?: unknown } | null)?.mark;
    if (typeof mark === 'string') hides[key.slice(prefix.length, -suffix.length)] = mark;
  }
  return hides;
}

function stage(key: string, value: string | null): void {
  pending.delete(key);
  pending.set(key, { value, at: stamp() });
  for (const listener of stagedListeners) listener(key);
  flushTimer ??= setTimeout(() => {
    try {
      flushViewState();
    } catch (error) {
      log.error('view state flush failed; kept for the next try', { error: String(error) });
    }
  }, FLUSH_DELAY_MS);
  flushTimer.unref();
  // Do not resurrect an already submitted or cleared task draft on a hard exit. Keep edits batched.
  if (value === null && /^view:[^/]+\/task:.*\/draft$/.test(key)) flushViewState();
}

export function flushViewState(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (!pending.size) return;
  const writes = [...pending];
  db.transaction((tx) => {
    for (const [key, { value, at }] of writes) {
      if (value === null) tx.delete(kv).where(eq(kv.key, NAMESPACE + key)).run();
      else tx.insert(kv).values({ key: NAMESPACE + key, value, updatedAt: at }).onConflictDoUpdate({ target: kv.key, set: { value, updatedAt: at } }).run();
    }
  });
  // Only what was written leaves: a save that arrived meanwhile has a newer stamp and stays.
  for (const [key, write] of writes) if (pending.get(key) === write) pending.delete(key);
}

const parse = (key: string, raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    log.error('view state row is malformed; not restored', { key });
    return undefined;
  }
};

/**
 * Every stored entry, oldest write first: the renderer asks once, before it draws the account (view-state-cache.ts). Read
 * straight from the database: better-sqlite3 is synchronous. A database that has no kv table yet (the first start,
 * before its migrations) has nothing stored.
 */
export function viewStateSnapshot(): Record<string, unknown> {
  const hasTable = db.all(sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'`).length > 0;
  const result: Record<string, unknown> = {};
  if (hasTable) {
    const rows = db.select().from(kv).where(kvKeyPrefix(NAMESPACE)).orderBy(asc(kv.updatedAt)).all();
    for (const row of rows) {
      const key = row.key.slice(NAMESPACE.length);
      if (pending.has(key)) continue;
      const value = parse(key, row.value);
      if (value !== undefined) result[key] = value;
    }
  }
  for (const [key, { value }] of pending) if (value !== null) result[key] = parse(key, value);
  return result;
}

/**
 * 这条会话在这台机器眼里是什么状态 —— 「确知已删除」只认一种:它的项目在这台机器上,会话行却没了
 * (归档会保留行)。项目也不在这台机器上 = 会话在
 * 别的机器上(咕咕 server、别的电脑):这里不知道它的死活,❌ 当成删了 —— 由那台机器说了算。
 */
async function restoredSessionState(sessionId: string, projectId: string): Promise<RestoredSessionState> {
  const [row] = await db
    .select({ archivedAt: sessions.archivedAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (row) return row.archivedAt ? 'archived' : 'live';
  if (!projectId) return 'deleted';
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
  return project ? 'deleted' : 'elsewhere';
}

function read(key: string): unknown {
  const staged = pending.get(key);
  if (staged) return staged.value === null ? null : parse(key, staged.value);
  const [row] = db.select({ value: kv.value }).from(kv).where(eq(kv.key, NAMESPACE + key)).limit(1).all();
  return row ? parse(key, row.value) ?? null : null;
}

export const viewStateService = {
  save: async (key: string, snapshot: unknown): Promise<void> => stage(key, JSON.stringify(snapshot)),

  /** One stored entry as it is now (main's own reads; the renderer read every entry before it drew the account). */
  get: async (key: string): Promise<unknown> => read(key),

  /** The workspace's saved navigation, as it may be restored (lib/workspace: the renderer reads it, main checks it). */
  restoreNavigation: async (snapshot: unknown): Promise<unknown> => {
    // #4277 开机不能默认落到已归档 / 已删除的会话上(见 navigation-restore.ts)。DB 查询一次,同步判。
    const session = (snapshot as { viewParams?: { session?: { sessionId?: unknown; projectId?: unknown } } } | null)
      ?.viewParams?.session;
    const sessionId = session?.sessionId;
    const projectId = typeof session?.projectId === 'string' ? session.projectId : '';
    const state = typeof sessionId === 'string' && sessionId ? await restoredSessionState(sessionId, projectId) : 'live';
    return sanitizeNavigationSnapshotForRestore(snapshot, () => state);
  },

  getAll: async (): Promise<Record<string, unknown>> => viewStateSnapshot(),

  del: async (key: string): Promise<void> => stage(key, null),

  /**
   * A session or project is gone here: its workspace node goes, in every account's document on this database
   * (`workspace:<account>/<kind>/<id>`, lib/workspace in the renderer).
   */
  forgetWorkspaceNode: async (kind: 'sessions' | 'projects', id: string): Promise<void> => {
    const suffix = `/${kind}/${id}`;
    const stored = db.select({ key: kv.key }).from(kv).where(kvKeyPrefix(`${NAMESPACE}workspace:`)).all().map((row) => row.key.slice(NAMESPACE.length));
    for (const key of new Set([...stored, ...pending.keys()])) if (key.startsWith('workspace:') && key.endsWith(suffix)) stage(key, null);
  },

  reset: async (): Promise<void> => {
    pending.clear();
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    db.delete(kv).where(kvKeyPrefix(NAMESPACE)).run();
  },
};
