import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { closeSync, openSync, statSync } from 'node:fs';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { messageReferenceId } from '@gugu/session-core/acp/client';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { activityPreviewSources } from '@gugu/session-chat-ui/activity-preview';
import type { StoredTurn } from '@gugu/session-core/session-record';
import type { TurnDirectory, TurnSpan, WrittenTurn } from '../session-timeline/turn-directory';

export const sessionIndexPath = (database: string) => `${database}.session-search.sqlite`;

function searchText(text: string): string {
  return readDeliveryEnvelope(text)?.body ?? text;
}

type IndexState = { stamp: string | null; retry_at: number | null };
export type TurnRow = { turn_id: string; started_at: number | null; ended_at: number | null; initiator: string | null; outcome_kind: string | null; outcome_message: string | null };

export function readIndexState(sqlite: Database.Database, sessionId: string): IndexState | undefined {
  return sqlite.prepare('SELECT stamp, retry_at FROM session_index_state WHERE session_id = ?').get(sessionId) as IndexState | undefined;
}

/** Beside the tables an older build knows, which it goes on using as they are: no new version of the file. */
const FOLLOWED = `
  CREATE TABLE IF NOT EXISTS session_index_cursor (session_id TEXT PRIMARY KEY, directory TEXT NOT NULL, wrote INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS session_index_loose (session_id TEXT NOT NULL, turn_id TEXT NOT NULL, PRIMARY KEY (session_id, turn_id)) WITHOUT ROWID;
`;
/** How much of the stored turns is held at once, in bytes of their lines; a longer one is held alone. */
const BATCH_BYTES = 4 << 20;

/** A session as its fold left it: its stored turns behind their directory (null: none is stored), and the rest. */
export type FoldedTurns = {
  generation: string;
  directory: Pick<TurnDirectory, 'since' | 'byId'> | null;
  read(spans: readonly TurnSpan[]): AsyncIterable<{ stored: StoredTurn }>;
  tail: readonly TranscriptTurn[];
};

/** Keep the old tables intact for downgrade and copy their already indexed rows once, off the main thread. */
export function openSessionIndex(database: string): Database.Database {
  const path = sessionIndexPath(database);
  try { closeSync(openSync(path, 'wx', 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const empty = statSync(path).size === 0;
  const index = new Database(path, { fileMustExist: true });
  try {
    if (empty) index.pragma('auto_vacuum = INCREMENTAL');
    index.pragma('journal_mode = WAL');
    index.exec(FOLLOWED);
    if (index.pragma('user_version', { simple: true }) === 1) return index;
    const legacy = new Database(database, { readonly: true });
    try {
      legacy.transaction(() => index.transaction(() => {
        index.exec(`
          CREATE TABLE session_index_turns (session_id TEXT NOT NULL, turn_id TEXT NOT NULL, started_at INTEGER,
          ended_at INTEGER, initiator TEXT, outcome_kind TEXT, outcome_message TEXT, PRIMARY KEY (session_id, turn_id)) WITHOUT ROWID;
          CREATE INDEX session_index_turns_order ON session_index_turns (session_id, started_at);
          CREATE TABLE turn_text_rows (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
          started_at INTEGER, item_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, activity TEXT, message_time TEXT);
          CREATE INDEX turn_text_rows_turn ON turn_text_rows (session_id, turn_id);
          CREATE VIRTUAL TABLE turn_text USING fts5(text, content = 'turn_text_rows', content_rowid = 'id', tokenize = 'trigram case_sensitive 0');
          CREATE TRIGGER turn_text_rows_insert AFTER INSERT ON turn_text_rows BEGIN
          INSERT INTO turn_text (rowid, text) VALUES (NEW.id, NEW.text);
          END;
          CREATE TRIGGER turn_text_rows_delete AFTER DELETE ON turn_text_rows BEGIN
          INSERT INTO turn_text (turn_text, rowid, text) VALUES ('delete', OLD.id, OLD.text);
          END;
          CREATE TABLE session_index_state (session_id TEXT PRIMARY KEY, stamp TEXT, retry_at INTEGER);
          CREATE TABLE session_index_hashes (session_id TEXT, turn_id TEXT, hash TEXT NOT NULL, PRIMARY KEY (session_id, turn_id)) WITHOUT ROWID;
        `);
        const tables = legacy.prepare("SELECT name FROM sqlite_master WHERE name IN ('session_index_turns', 'turn_text_rows', 'kv')").all();
        if (tables.length === 3) {
          const turns = index.prepare('INSERT INTO session_index_turns VALUES (?, ?, ?, ?, ?, ?, ?)');
          const text = index.prepare('INSERT INTO turn_text_rows VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
          const mark = index.prepare('INSERT INTO session_index_state (session_id) VALUES (?)');
          for (const row of legacy.prepare('SELECT * FROM session_index_turns').raw().iterate()) turns.run(...row as unknown[]);
          for (const row of legacy.prepare('SELECT * FROM turn_text_rows').raw().iterate()) text.run(...row as unknown[]);
          for (const row of legacy.prepare("SELECT substr(key, 15) FROM kv WHERE key LIKE 'session-index:%'").raw().iterate()) mark.run(...row as unknown[]);
        }
        index.pragma('user_version = 1');
      })())();
    } finally {
      legacy.close();
    }
    return index;
  } catch (error) {
    index.close();
    throw error;
  }
}

export function createSessionIndexStore(sqlite: Database.Database) {
  function outcomeMessage(turn: TranscriptTurn): string | null {
    const outcome = turn.outcome as { detail?: string; said?: string } | undefined;
    return outcome?.detail ?? outcome?.said ?? null;
  }

  const removeText = sqlite.prepare('DELETE FROM turn_text_rows WHERE session_id = ? AND turn_id = ?');
  const removeTurn = sqlite.prepare('DELETE FROM session_index_turns WHERE session_id = ? AND turn_id = ?');
  const removeHash = sqlite.prepare('DELETE FROM session_index_hashes WHERE session_id = ? AND turn_id = ?');
  const storedHash = sqlite.prepare('SELECT hash FROM session_index_hashes WHERE session_id = ? AND turn_id = ?').pluck();
  const setHash = sqlite.prepare('INSERT OR REPLACE INTO session_index_hashes VALUES (?, ?, ?)');
  const insertTurn = sqlite.prepare('INSERT OR REPLACE INTO session_index_turns VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertText = sqlite.prepare(`INSERT INTO turn_text_rows (session_id, turn_id, started_at, item_id, role, text, activity)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const storedIds = sqlite.prepare('SELECT turn_id FROM session_index_turns WHERE session_id = ?').pluck();
  const markIndexed = sqlite.prepare('INSERT OR REPLACE INTO session_index_state (session_id, stamp) VALUES (?, ?)');
  const clearStamp = sqlite.prepare('UPDATE session_index_state SET stamp = NULL WHERE session_id = ?');
  const deleteState = sqlite.prepare('DELETE FROM session_index_state WHERE session_id = ?');

  const cursorOf = sqlite.prepare('SELECT directory, wrote FROM session_index_cursor WHERE session_id = ?');
  const setCursor = sqlite.prepare('INSERT OR REPLACE INTO session_index_cursor VALUES (?, ?, ?)');
  const dropCursor = sqlite.prepare('DELETE FROM session_index_cursor WHERE session_id = ?');
  const loosen = sqlite.prepare('INSERT OR IGNORE INTO session_index_loose VALUES (?, ?)');
  const loosenAll = sqlite.prepare('INSERT OR IGNORE INTO session_index_loose SELECT session_id, turn_id FROM session_index_turns WHERE session_id = ?');
  const tighten = sqlite.prepare('DELETE FROM session_index_loose WHERE session_id = ? AND turn_id = ?');
  const looseIds = sqlite.prepare('SELECT turn_id FROM session_index_loose WHERE session_id = ?').pluck();

  function dropTurn(sessionId: string, id: string): void {
    removeText.run(sessionId, id);
    removeTurn.run(sessionId, id);
    removeHash.run(sessionId, id);
    tighten.run(sessionId, id);
  }

  function putTurn(sessionId: string, turn: TranscriptTurn): boolean {
    const facts = [turn.startedAt ?? null, turn.endedAt ?? null, turn.initiator ?? null, turn.outcome?.kind ?? null, outcomeMessage(turn)];
    const rows: (string | null)[][] = [];
    let activity: Map<string, unknown> | null = null;
    for (const item of turn.items) {
      if (item.kind !== 'message' || typeof item.text !== 'string') continue;
      const text = searchText(item.text);
      if (!text) continue;
      activity ??= activityPreviewSources(turn);
      const id = messageReferenceId(turn, item.id) ?? item.id;
      rows.push([id, item.role, text, JSON.stringify(activity.get(id) ?? null)]);
    }
    const hash = createHash('sha256').update(JSON.stringify([facts, rows])).digest('base64');
    if (storedHash.get(sessionId, turn.id) === hash) return false;
    removeText.run(sessionId, turn.id);
    insertTurn.run(sessionId, turn.id, ...facts);
    for (const row of rows) insertText.run(sessionId, turn.id, turn.startedAt ?? null, ...row);
    setHash.run(sessionId, turn.id, hash);
    return true;
  }

  const putStored = sqlite.transaction((sessionId: string, turns: readonly TranscriptTurn[], cursor?: { directory: string; wrote: number }) => {
    for (const turn of turns) { putTurn(sessionId, turn); tighten.run(sessionId, turn.id); }
    if (cursor) setCursor.run(sessionId, cursor.directory, cursor.wrote);
  });

  const putLoose = sqlite.transaction((sessionId: string, turns: readonly TranscriptTurn[]) => {
    for (const turn of turns) { putTurn(sessionId, turn); loosen.run(sessionId, turn.id); }
  });

  const begin = sqlite.transaction((sessionId: string, directory: string, gone: readonly string[]) => {
    clearStamp.run(sessionId);
    for (const id of gone) loosen.run(sessionId, id);
    if ((cursorOf.get(sessionId) as { directory: string } | undefined)?.directory === directory) return;
    loosenAll.run(sessionId);
    setCursor.run(sessionId, directory, 0);
  });

  async function putSpans(sessionId: string, folded: FoldedTurns, spans: readonly WrittenTurn[], directory?: string): Promise<void> {
    for (let at = 0; at < spans.length;) {
      const batch = [spans[at++]!];
      for (let bytes = batch[0]!.size; at < spans.length && bytes + spans[at]!.size <= BATCH_BYTES; at += 1) { bytes += spans[at]!.size; batch.push(spans[at]!); }
      const turns: TranscriptTurn[] = [];
      for await (const { stored } of folded.read(batch)) turns.push(stored.turn);
      putStored(sessionId, turns, directory === undefined ? undefined : { directory, wrote: batch.at(-1)!.wrote });
    }
  }

  /**
   * @@@index-follows - brings the index up to the session's fold. A stored turn is read once: the cursor is how far into
   * the writes of the turns' directory the index has come, kept with each batch it writes, so a read cut off goes on from
   * there. A turn that no store was seen to hold (the fold's tail, a live update; all of them when the directory is
   * another) is loose: the next call has it from the tail or from the store, or drops it. The stamp is cleared first
   * and set by `mark`.
   */
  async function follow(sessionId: string, folded: FoldedTurns): Promise<void> {
    const { directory, generation, tail } = folded;
    const known = cursorOf.get(sessionId) as { directory: string; wrote: number } | undefined;
    const [ofGeneration, id] = known?.directory.split('/') ?? [];
    const news = directory?.since(ofGeneration === generation ? id ?? null : null, known?.wrote ?? 0);
    const name = `${generation}/${news?.key ?? ''}`;
    begin(sessionId, name, news?.gone ?? []);
    if (news) await putSpans(sessionId, folded, news.written, name);
    const held = new Set(tail.map((turn) => turn.id));
    const left = (looseIds.all(sessionId) as string[]).filter((one) => !held.has(one));
    const stored = directory && left.length ? directory.byId(left) : [];
    await putSpans(sessionId, folded, stored);
    const kept = new Set(stored.map((one) => one.id));
    dropAll(sessionId, left.filter((one) => !kept.has(one)));
    putLoose(sessionId, tail);
  }

  const dropAll = sqlite.transaction((sessionId: string, ids: readonly string[]) => { for (const id of ids) dropTurn(sessionId, id); });

  const update = sqlite.transaction((sessionId: string, turns: readonly TranscriptTurn[], removed: readonly string[]) => {
    let changed = removed.length > 0;
    for (const id of removed) dropTurn(sessionId, id);
    for (const turn of turns) if (putTurn(sessionId, turn)) { changed = true; loosen.run(sessionId, turn.id); }
    if (changed) clearStamp.run(sessionId);
  });

  /** The session is these turns and no other. */
  const only = sqlite.transaction((sessionId: string, turns: readonly TranscriptTurn[]) => {
    const kept = new Set(turns.map((turn) => turn.id));
    for (const id of storedIds.all(sessionId) as string[]) if (!kept.has(id)) dropTurn(sessionId, id);
    putLoose(sessionId, turns);
    dropCursor.run(sessionId);
    markIndexed.run(sessionId, null);
  });

  const drop = sqlite.transaction((sessionId: string) => {
    for (const id of storedIds.all(sessionId) as string[]) dropTurn(sessionId, id);
    deleteState.run(sessionId);
    dropCursor.run(sessionId);
  });

  const missing = sqlite.prepare(`INSERT INTO session_index_state (session_id, retry_at) VALUES (?, ?)
    ON CONFLICT(session_id) DO UPDATE SET retry_at = excluded.retry_at WHERE retry_at IS NOT NULL`);

  return { follow, update, only, drop,
    mark(sessionId: string, stamp: string | null) { markIndexed.run(sessionId, stamp); },
    failed(sessionId: string, retryAt: number) { missing.run(sessionId, retryAt); },
  };
}
