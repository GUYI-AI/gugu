import type Database from 'better-sqlite3';
import { DISPLAY_INDEX_BATCH_KEYS, type DisplayIndex } from '@gugu/session-core/session-record/display-contract';

const INDEX_SCAN_LIMIT = 1024;

export function pageLimit(value: number | undefined, defaultValue: number, maximum: number): number {
  if (value === undefined) return defaultValue;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(`Invalid display directory page limit: ${value}`);
  }
  return value;
}

/** Writes are visible to this decoder alone until the directory commits or rolls back them. */
export class DisplayDirectoryIndex implements DisplayIndex {
  private readonly committed: Database.Statement<[number | null, string, string], { value: string }>;
  private readonly readMany: (namespace: string, keys: readonly string[]) => Array<{ key: string; value: string }>;
  private readonly remove: Database.Statement<[number, string, string]>;
  private readonly upsert: Database.Statement<[number, string, string, string]>;
  // Writes since the last commit or rollback, by `namespace\0key`: the value, or null for a deletion. At most a
  // display segment's keys are held, which a commit publishes in its own transaction.
  private readonly pending = new Map<string, string | null>();

  constructor(private readonly db: Database.Database, private readonly lineage: () => number | null,
    private readonly writing: () => void) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS decoder_index (
        lineage INTEGER NOT NULL,
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (lineage, namespace, key)
      ) WITHOUT ROWID;
    `);
    this.committed = db.prepare('SELECT value FROM decoder_index WHERE lineage = ? AND namespace = ? AND key = ?');
    const lookup = db.prepare<(string | number | null)[], { key: string; value: string }>(`
      WITH requested(key) AS (VALUES ${Array.from({ length: DISPLAY_INDEX_BATCH_KEYS }, () => '(?)').join(', ')})
      SELECT saved.key, saved.value FROM requested
      JOIN decoder_index AS saved ON saved.lineage = ? AND saved.namespace = ? AND saved.key = requested.key
    `);
    this.readMany = db.transaction((namespace: string, keys: readonly string[]) => {
      const lineage = this.lineage();
      const rows: Array<{ key: string; value: string }> = [];
      for (let at = 0; at < keys.length; at += DISPLAY_INDEX_BATCH_KEYS) {
        const batch: (string | null)[] = keys.slice(at, at + DISPLAY_INDEX_BATCH_KEYS);
        while (batch.length < DISPLAY_INDEX_BATCH_KEYS) batch.push(null);
        rows.push(...lookup.all(...batch, lineage, namespace));
      }
      return rows;
    });
    this.remove = db.prepare('DELETE FROM decoder_index WHERE lineage = ? AND namespace = ? AND key = ?');
    this.upsert = db.prepare(`
      INSERT INTO decoder_index VALUES (?, ?, ?, ?)
      ON CONFLICT(lineage, namespace, key) DO UPDATE SET value = excluded.value
    `);
  }

  get(namespace: string, key: string): string | undefined {
    const slot = `${namespace}\0${key}`;
    if (this.pending.has(slot)) return this.pending.get(slot) ?? undefined;
    return this.committed.get(this.lineage(), namespace, key)?.value;
  }

  getMany(namespace: string, keys: readonly string[]): ReadonlyMap<string, string> {
    const values = new Map<string, string>();
    const unwritten: string[] = [];
    for (const key of new Set(keys)) {
      const slot = `${namespace}\0${key}`;
      if (!this.pending.has(slot)) unwritten.push(key);
      else if (this.pending.get(slot) != null) values.set(key, this.pending.get(slot)!);
    }
    if (unwritten.length) for (const { key, value } of this.readMany(namespace, unwritten)) values.set(key, value);
    return values;
  }

  set(namespace: string, key: string, value: string): void {
    this.writing();
    this.pending.set(`${namespace}\0${key}`, value);
  }

  delete(namespace: string, key: string): void {
    this.writing();
    this.pending.set(`${namespace}\0${key}`, null);
  }

  scan(namespace: string, input?: { after?: string; limit?: number }): readonly (readonly [string, string])[] {
    const limit = pageLimit(input?.limit, 128, INDEX_SCAN_LIMIT);
    const after = input?.after;
    const prefix = `${namespace}\0`;
    const written = [...this.pending].filter(([slot]) => slot.startsWith(prefix))
      .map(([slot, value]) => [slot.slice(prefix.length), value] as const).filter(([key]) => after === undefined || key > after);
    // Each written key can hide at most one committed row of the page.
    const hidden = new Set(written.map(([key]) => key));
    const saved = this.db.prepare<{ namespace: string; after?: string; lineage: number | null; limit: number }, { key: string; value: string }>(`
      SELECT key, value FROM decoder_index WHERE lineage = @lineage AND namespace = @namespace${after === undefined ? '' : ' AND key > @after'}
      ORDER BY key LIMIT @limit
    `).all({ namespace, after, lineage: this.lineage(), limit: limit + hidden.size })
      .filter(({ key }) => !hidden.has(key)).map(({ key, value }) => [key, value] as const);
    return [...written.filter((entry): entry is readonly [string, string] => entry[1] !== null), ...saved]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, limit);
  }

  /** Runs inside the directory commit's transaction. */
  publish(lineage: number): void {
    for (const [slot, value] of this.pending) {
      const split = slot.indexOf('\0');
      const namespace = slot.slice(0, split), key = slot.slice(split + 1);
      if (value === null) this.remove.run(lineage, namespace, key);
      else this.upsert.run(lineage, namespace, key, value);
    }
    this.discard();
  }

  discard(): void {
    this.pending.clear();
  }
}
