import { createHash } from 'node:crypto';
import type BetterSqlite3 from 'better-sqlite3';
import journal from '@root/drizzle/meta/_journal.json';
import { sameHostPrompt, type HostPrompt, type PromptTurn } from '@gugu/session-core/acp/native-prompt';
import { databaseSpace, recordDatabaseSpaceChange, type DatabaseSpace } from './space';

// Vite bundles all migration SQL files at build time — no runtime path resolution needed.
// Each value is the raw SQL string content of the file.
const sqlFiles = import.meta.glob('@root/drizzle/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

type JournalEntry = { idx: number; when: number; tag: string; breakpoints: boolean };
export type PendingMigration = { tag: string; when: number; sql: string };

export function bundledMigrations(): PendingMigration[] {
  return (journal as { entries: JournalEntry[] }).entries.map((entry) => {
    const sqlKey = Object.keys(sqlFiles).find((k) => k.includes(entry.tag));
    if (!sqlKey) throw new Error(`Missing bundled SQL for migration: ${entry.tag}`);
    return { tag: entry.tag, when: entry.when, sql: sqlFiles[sqlKey] };
  });
}

/**
 * Applies every migration newer than the last recorded one, all in one transaction.
 *
 * @@@foreign-keys-off - `PRAGMA foreign_keys` is a no-op inside a transaction, so the `PRAGMA
 * foreign_keys=OFF` that drizzle-kit writes into table-rebuild migrations never took effect here: the
 * `DROP TABLE <old>` of a rebuild then runs its implicit DELETE with cascades on and empties every child
 * table pointing at it. Enforcement is therefore switched off around the transaction, and the result is
 * checked with `foreign_key_check` before commit: a violation the batch introduced throws and rolls the
 * whole batch back. Violations already in the database before the batch are not the batch's doing
 * (columns added by `ALTER TABLE … REFERENCES` never validated old rows), so they don't block it.
 */
export function applyMigrations(
  connection: BetterSqlite3.Database,
  migrations: readonly PendingMigration[]
): void {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS __drizzle_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    )
  `);

  const lastRow = connection
    .prepare('SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1')
    .get() as { created_at: number } | undefined;
  const lastTimestamp = lastRow?.created_at ?? 0;
  const pending = migrations.filter((migration) => migration.when > lastTimestamp);
  if (pending.length === 0) return;

  // Counted per child→parent pair, not per row: a rebuilt table gets new rowids, so a row-level diff would
  // report every old violation in it as new.
  const violations = () => {
    const counts = new Map<string, number>();
    for (const row of connection.pragma('foreign_key_check') as { table: string; parent: string }[]) {
      const pair = `${row.table}→${row.parent}`;
      counts.set(pair, (counts.get(pair) ?? 0) + 1);
    }
    return counts;
  };
  const spaceBefore = databaseSpace(connection);
  const enforced = connection.pragma('foreign_keys', { simple: true }) === 1;
  connection.pragma('foreign_keys = OFF');
  try {
    connection.transaction(() => {
      const before = violations();
      for (const migration of pending) {
        for (const stmt of migration.sql.split('--> statement-breakpoint')) {
          const trimmed = stmt.trim();
          if (trimmed) connection.exec(trimmed);
        }
        connection
          .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
          .run(createHash('sha256').update(migration.sql).digest('hex'), migration.when);
      }
      const introduced = [...violations()]
        .filter(([pair, n]) => n > (before.get(pair) ?? 0))
        .map(([pair, n]) => `${pair}: ${before.get(pair) ?? 0} → ${n}`);
      if (introduced.length > 0) {
        throw new Error(
          `Migrations ${pending.map((m) => m.tag).join(', ')} introduced foreign key violations (${introduced.join('; ')})`
        );
      }
    })();
  } finally {
    if (enforced) connection.pragma('foreign_keys = ON');
  }
  recordDatabaseSpaceChange(connection, pending.map(m => m.tag).join(', '), spaceBefore);
}

/** kv key prefix → receipt kind, as builds before 0071 kept them (`<prefix><session id>:<key>`). */
const LEGACY_PROMPT_RECEIPTS = [
  ['native-prompt:', 'prompt'], ['native-prompt-turn:', 'turns'], ['native-prompt-turn-id:', 'turn-id'], ['session-context-sent:', 'context-sent'],
] as const;

/**
 * @@@legacy-receipts - Prompt receipts were kv keys until 0071 moved them to `session_prompt_receipts`, which goes with
 * the session row. A failed version switch runs the previous build on this same database (0043 @@@rollback-title), and
 * that build writes them as kv keys again. So every start adopts whatever kv receipts it finds: a session that still
 * exists gets them in the table, kept by the same rules this build keeps them by (`mergeAdoptedReceipt`), a deleted
 * session's are dropped. The previous build reads none of
 * the moved ones; it falls back to the agent's own text for those prompts. A start with none to adopt costs four index
 * range reads. What stays in kv is rebuilt into a fresh table rather than deleted row by row (~140k rows on a
 * long-lived host: seconds against a fraction of one). Retire this with rollback to builds before 0071.
 */
function adoptLegacyPromptReceipts(connection: BetterSqlite3.Database): void {
  const ranges = LEGACY_PROMPT_RECEIPTS.map(([prefix, kind]) => ({ prefix, kind, end: prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1) }));
  const legacy = ranges.reduce((n, { prefix, end }) =>
    n + (connection.prepare('SELECT count(*) AS n FROM kv WHERE key >= ? AND key < ?').get(prefix, end) as { n: number }).n, 0);
  if (legacy === 0) return;
  const before = databaseSpace(connection);
  connection.transaction(() => {
    for (const range of ranges) mergeLegacyReceipts(connection, range);
    const adopt = connection.prepare(`INSERT OR REPLACE INTO session_prompt_receipts (session_id, kind, key, value)
      SELECT substr(rest, 1, instr(rest, ':') - 1), ?, substr(rest, instr(rest, ':') + 1), value
      FROM (SELECT substr(key, ?) AS rest, value FROM kv WHERE key >= ? AND key < ?)
      WHERE instr(rest, ':') > 1 AND substr(rest, 1, instr(rest, ':') - 1) IN (SELECT id FROM sessions)`);
    for (const { prefix, kind, end } of ranges) adopt.run(kind, prefix.length + 1, prefix, end);
    const outside = ranges.map(() => '(key >= ? AND key < ?)').join(' OR ');
    connection.exec(`CREATE TABLE __new_kv (key text PRIMARY KEY NOT NULL, value text NOT NULL, updated_at integer DEFAULT CURRENT_TIMESTAMP NOT NULL)`);
    connection.prepare(`INSERT INTO __new_kv (key, value, updated_at) SELECT key, value, updated_at FROM kv WHERE NOT (${outside})`)
      .run(...ranges.flatMap(({ prefix, end }) => [prefix, end]));
    connection.exec('DROP TABLE kv; ALTER TABLE __new_kv RENAME TO kv; CREATE UNIQUE INDEX idx_kv_key ON kv (key);');
  })();
  recordDatabaseSpaceChange(connection, 'legacy prompt receipts adopted', before);
}

/**
 * A receipt both this build and a previous one kept for the same key, merged by the rules `keepNativePromptReceipts`
 * keeps them by — not the later write replacing the other:
 * - the person's original words (`prompt`): unknown (null) stays unknown, and two different originals become unknown
 *   (❌ the later one applied to both turns of the same digest);
 * - the turns a prompt was sent in (`turns`): both lists, the table's links first, then the other's it lacks, by
 *   (turn, opened) (❌ [t8] alone folding two turns' replies into one);
 * - the turn of a message id, the context last sent (`turn-id`, `context-sent`): an assignment, the later write.
 */
function mergeAdoptedReceipt(kind: string, kept: string, legacy: string): string {
  if (kind === 'prompt') {
    const read = (value: string): HostPrompt | null => {
      const parsed = JSON.parse(value) as string | HostPrompt | null;
      return typeof parsed === 'string' ? { text: parsed } : parsed;
    };
    const keptPrompt = read(kept);
    return JSON.stringify(keptPrompt === null || !sameHostPrompt(keptPrompt, read(legacy)) ? null : keptPrompt);
  }
  if (kind === 'turns') {
    const merged = JSON.parse(kept) as PromptTurn[];
    for (const link of JSON.parse(legacy) as PromptTurn[]) {
      if (!merged.some(one => one.turn === link.turn && one.opened === link.opened)) merged.push(link);
    }
    return JSON.stringify(merged);
  }
  return legacy;
}

/** Before adoption: each legacy key that collides with a table row is rewritten to the merged value, which adoption then writes. */
function mergeLegacyReceipts(connection: BetterSqlite3.Database, { prefix, end, kind }: { prefix: string; end: string; kind: string }): void {
  const start = prefix.length + 1;
  const both = connection.prepare(`SELECT kv.key AS key, kv.value AS legacy, t.value AS kept FROM kv
    JOIN session_prompt_receipts t ON t.kind = ?
      AND t.session_id = substr(kv.key, ?, instr(substr(kv.key, ?), ':') - 1)
      AND t.key = substr(kv.key, ? + instr(substr(kv.key, ?), ':'))
    WHERE kv.key >= ? AND kv.key < ?`).all(kind, start, start, start, start, prefix, end) as Array<{ key: string; legacy: string; kept: string }>;
  const update = connection.prepare('UPDATE kv SET value = ? WHERE key = ?');
  for (const { key, legacy, kept } of both) update.run(mergeAdoptedReceipt(kind, kept, legacy), key);
}

const SEARCH_INDEX_VERSION = '11';
/**
 * Creates the FTS5 full-text search virtual table used by the command palette.
 * This is managed outside the Drizzle migration system because Drizzle cannot
 * generate FTS5 virtual table DDL. The table is version-gated via the `kv`
 * table so it can be safely dropped and recreated when the schema changes.
 */
function ensureSearchIndex(connection: BetterSqlite3.Database): void {
  let before: DatabaseSpace | undefined;
  connection.transaction(() => {
    // Bump this version string whenever the FTS schema changes — the table is
    // dropped and recreated, and backfill() + seedCommands() repopulate it.
    // 7: a session is indexed by its one name (session-name.ts), not the dropped `sessions.title` (6 was
    // already taken by the said-in-tasks search, so installs that built 6 rebuild once more).
    // 8: turn_text_rows.item_id holds the message's source identity, the one a reveal compares.
    // 9: extract each turn's identity before expanding its messages, including in live-write triggers.
    // 10: turn text and the turn index are written from each session's timeline (core/session-index), not session_turns.
    // 11: search_index.keywords holds the folded name keys (normalizeMentionKey) the palette's query is folded to.
    const row = connection.prepare(`SELECT value FROM kv WHERE key = 'fts_version'`).get() as
      | { value: string }
      | undefined;

    if (row?.value !== SEARCH_INDEX_VERSION) {
      before = databaseSpace(connection);
      connection.exec(`DROP TABLE IF EXISTS search_index`);
      ensureSessionIndex(connection);
      connection.exec(`
        CREATE VIRTUAL TABLE search_index USING fts5(
          item_type,
          item_id    UNINDEXED,
          project_id UNINDEXED,
          title,
          keywords,
          tokenize = 'trigram case_sensitive 0'
        )
      `);
      connection.prepare("DELETE FROM kv WHERE key IN ('turn_text_backfilled', 'turn_text_backfill_cursor') OR key LIKE 'session-index:%'").run();
      connection
        .prepare(
          `INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES ('fts_version', ?, unixepoch())`
        )
        .run(SEARCH_INDEX_VERSION);
    }
  })();
  if (before) recordDatabaseSpaceChange(connection, 'search-index rebuild', before);
}

/**
 * What each session's timeline holds, for the readers that ask about sessions not open (core/session-index writes it,
 * from the timeline, and nothing else does): `session_index_turns`, one row per turn (when, who began it, how it
 * ended), and `turn_text_rows`, what the person and the agent said in it, with `turn_text` its trigram FTS5 index
 * (external content). Derived, rebuilt from the records whenever the search index version changes.
 */
function ensureSessionIndex(connection: BetterSqlite3.Database): void {
  connection.exec(`
    DROP TABLE IF EXISTS turn_text;
    DROP TABLE IF EXISTS turn_text_rows;
    DROP TABLE IF EXISTS session_index_turns;
    CREATE TABLE session_index_turns (session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, turn_id TEXT NOT NULL, started_at INTEGER,
      ended_at INTEGER, initiator TEXT, outcome_kind TEXT, outcome_message TEXT, PRIMARY KEY (session_id, turn_id)) WITHOUT ROWID;
    CREATE INDEX session_index_turns_order ON session_index_turns (session_id, started_at);
    CREATE TABLE turn_text_rows (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, turn_id TEXT NOT NULL,
      started_at INTEGER, item_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, activity TEXT, message_time TEXT);
    CREATE INDEX turn_text_rows_turn ON turn_text_rows (session_id, turn_id);
    CREATE VIRTUAL TABLE turn_text USING fts5(text, content = 'turn_text_rows', content_rowid = 'id', tokenize = 'trigram case_sensitive 0');
    CREATE TRIGGER turn_text_rows_insert AFTER INSERT ON turn_text_rows BEGIN
      INSERT INTO turn_text (rowid, text) VALUES (NEW.id, NEW.text);
    END;
    CREATE TRIGGER turn_text_rows_delete AFTER DELETE ON turn_text_rows BEGIN
      INSERT INTO turn_text (turn_text, rowid, text) VALUES ('delete', OLD.id, OLD.text);
    END;
  `);
}

/**
 * Creates the keyed identity table, FTS5 virtual table, and companion meta
 * table used for workspace file indexing. Managed outside Drizzle (same reason
 * as ensureSearchIndex).
 * Version-gated via `kv` so the tables can be dropped and recreated on schema
 * changes without a full Drizzle migration.
 */
function ensureFileIndex(connection: BetterSqlite3.Database): void {
  let before: DatabaseSpace | undefined;
  connection.transaction(() => {
    const FILE_INDEX_VERSION = '5';

    const row = connection.prepare(`SELECT value FROM kv WHERE key = 'file_index_version'`).get() as
      | { value: string }
      | undefined;

    if (row?.value === FILE_INDEX_VERSION) return;

    before = databaseSpace(connection);
    connection.exec(`DROP TABLE IF EXISTS workspace_file_index`);
    connection.exec(`DROP TABLE IF EXISTS workspace_file_index_rows`);
    connection.exec(`DROP TABLE IF EXISTS workspace_file_index_meta`);
    connection.exec(`
      CREATE TABLE workspace_file_index_rows (
        rowid        INTEGER PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        path         TEXT NOT NULL,
        filename     TEXT NOT NULL,
        UNIQUE(workspace_id, path)
      );
    `);
    connection.exec(`
      CREATE VIRTUAL TABLE workspace_file_index USING fts5(
        workspace_id UNINDEXED,
        path,
        filename,
        tokenize = 'trigram case_sensitive 0',
        content = ''
      )
    `);
    connection.exec(`
      CREATE TABLE workspace_file_index_meta (
        workspace_id     TEXT PRIMARY KEY,
        indexed_at       INTEGER NOT NULL,
        root_path        TEXT NOT NULL,
        status           TEXT NOT NULL
          CHECK (status IN ('complete', 'stale', 'truncated')),
        file_count       INTEGER NOT NULL,
        truncate_reason  TEXT
          CHECK (truncate_reason IS NULL OR truncate_reason IN ('maxEntries', 'timeBudget'))
      )
    `);
    connection
      .prepare(
        `INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES ('file_index_version', ?, unixepoch())`
      )
      .run(FILE_INDEX_VERSION);
  })();
  if (before) recordDatabaseSpaceChange(connection, 'file-index rebuild', before);
}

/**
 * Runs all pending migrations against the provided SQLite connection (or the
 * app's shared singleton when called without arguments). Call this once in
 * main.ts before any db queries run.
 *
 * Accepts an explicit connection so migration tests and fixture generators can
 * pass an in-memory database without pulling in the Electron-dependent client
 * module at import time.
 *
 * Returns the connection that was used.
 */
export async function initializeDatabase(
  connection?: BetterSqlite3.Database
): Promise<BetterSqlite3.Database> {
  // Lazily import the app singleton only when no explicit connection is given.
  // This keeps the module importable in non-Electron environments (Vitest).
  const conn = connection ?? (await import('./client')).sessionDatabaseConnection();
  conn.pragma('foreign_keys = ON');
  // Search text was once kept by triggers on session_turns, calling functions no connection registers any more.
  conn.exec(`DROP TRIGGER IF EXISTS session_turns_text_insert; DROP TRIGGER IF EXISTS session_turns_text_update;
    DROP TRIGGER IF EXISTS session_turns_text_delete;`);
  applyMigrations(conn, bundledMigrations());
  adoptLegacyPromptReceipts(conn);
  ensureSearchIndex(conn);
  ensureFileIndex(conn);
  return conn;
}
