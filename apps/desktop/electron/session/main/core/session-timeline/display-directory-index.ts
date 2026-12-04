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

/** Scratch writes stay on disk and are visible to this decoder until the directory commits or rolls back. */
export class DisplayDirectoryIndex implements DisplayIndex {
  private readonly pending: Database.Statement<[string, string], { value: string | null }>;
  private readonly committed: Database.Statement<[number | null, string, string], { value: string }>;
  readonly getMany: DisplayIndex['getMany'];
  private readonly stageWrite: Database.Statement<[string, string, string | null]>;
  /** The rows of `decoder_pending`, which only `stage` and `discard` change. */
  private readonly staged = new Map<string, string | null>();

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
      CREATE TEMP TABLE decoder_pending (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT,
        PRIMARY KEY (namespace, key)
      ) WITHOUT ROWID;
    `);
    this.pending = db.prepare('SELECT value FROM decoder_pending WHERE namespace = ? AND key = ?');
    this.committed = db.prepare('SELECT value FROM decoder_index WHERE lineage = ? AND namespace = ? AND key = ?');
    const lookup = db.prepare<(string | number | null)[], { key: string; value: string }>(`
      WITH requested(key) AS (VALUES ${Array.from({ length: DISPLAY_INDEX_BATCH_KEYS }, () => '(?)').join(', ')})
      SELECT requested.key, CASE WHEN staged.key IS NULL THEN saved.value ELSE staged.value END AS value
      FROM requested
      LEFT JOIN decoder_pending AS staged ON staged.namespace = ? AND staged.key = requested.key
      LEFT JOIN decoder_index AS saved
        ON staged.key IS NULL AND saved.lineage = ? AND saved.namespace = ? AND saved.key = requested.key
      WHERE staged.value IS NOT NULL OR saved.value IS NOT NULL
    `);
    this.getMany = db.transaction((namespace: string, keys: readonly string[]) => {
      const values = new Map<string, string>();
      if (!keys.length) return values;
      const lineage = this.lineage();
      const unique = [...new Set(keys)];
      for (let at = 0; at < unique.length; at += DISPLAY_INDEX_BATCH_KEYS) {
        const batch: (string | null)[] = unique.slice(at, at + DISPLAY_INDEX_BATCH_KEYS);
        while (batch.length < DISPLAY_INDEX_BATCH_KEYS) batch.push(null);
        for (const { key, value } of lookup.all(...batch, namespace, lineage, namespace)) values.set(key, value);
      }
      return values;
    });
    this.stageWrite = db.prepare(`
      INSERT INTO decoder_pending VALUES (?, ?, ?)
      ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value
    `);
  }

  get(namespace: string, key: string): string | undefined {
    const staged = this.pending.get(namespace, key);
    return staged ? staged.value ?? undefined : this.committed.get(this.lineage(), namespace, key)?.value;
  }

  private stage(namespace: string, key: string, value: string | null): void {
    this.writing();
    // A fold re-states every owner key of its window at each block; a value already staged is left as it is.
    const slot = `${namespace}\0${key}`;
    if (this.staged.has(slot) && this.staged.get(slot) === value) return;
    this.stageWrite.run(namespace, key, value);
    this.staged.set(slot, value);
  }

  set(namespace: string, key: string, value: string): void { this.stage(namespace, key, value); }

  delete(namespace: string, key: string): void { this.stage(namespace, key, null); }

  scan(namespace: string, input?: { after?: string; limit?: number }): readonly (readonly [string, string])[] {
    const limit = pageLimit(input?.limit, 128, INDEX_SCAN_LIMIT);
    const after = input?.after;
    const range = after === undefined ? '' : ' AND key > @after';
    return this.db.prepare<{
      namespace: string; after?: string; lineage: number | null; limit: number;
    }, { key: string; value: string }>(`
      SELECT key, value FROM decoder_pending
        WHERE namespace = @namespace AND value IS NOT NULL${range}
      UNION ALL
      SELECT key, value FROM decoder_index AS old
        WHERE lineage = @lineage AND namespace = @namespace${range}
        AND NOT EXISTS (
          SELECT 1 FROM decoder_pending WHERE namespace = old.namespace AND key = old.key
        )
      ORDER BY key LIMIT @limit
    `).all({ namespace, after, lineage: this.lineage(), limit })
      .map(({ key, value }) => [key, value]);
  }

  publish(lineage: number): void {
    this.db.prepare(`
      DELETE FROM decoder_index
        WHERE lineage = ? AND (namespace, key) IN (
          SELECT namespace, key FROM decoder_pending WHERE value IS NULL
        )
    `).run(lineage);
    this.db.prepare(`
      INSERT INTO decoder_index SELECT ?, namespace, key, value FROM decoder_pending WHERE value IS NOT NULL
      ON CONFLICT(lineage, namespace, key) DO UPDATE SET value = excluded.value
    `).run(lineage);
    this.discard();
  }

  discard(): void {
    this.db.exec('DELETE FROM decoder_pending');
    this.staged.clear();
  }
}
