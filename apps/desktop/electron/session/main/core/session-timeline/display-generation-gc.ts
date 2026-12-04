import type Database from 'better-sqlite3';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DECODER_FILE } from './display-decoder-pins';
import { syncDisplayDirectory } from './display-segment-disk';

const RETIRE_BATCH = 128;
const UNLINK_RETRY_MS = 30_000;
const SEGMENT_FILE = /^s[0-9]+-g[0-9]+-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.jsonl$/;

type RetiredSegment = { generation: number; number: number; file: string };

// A mixed journal page may still point to the preceding native generation.
const LIVE_POSITION = `
  EXISTS (SELECT 1 FROM segment_heads h WHERE (h.generation, h.number) = (s.generation, s.number))
  OR EXISTS (SELECT 1 FROM turns t WHERE (t.generation, t.segment) = (s.generation, s.number))
  OR EXISTS (SELECT 1 FROM journal_display j
    WHERE (j.nativeGeneration, j.nativeSegment) = (s.generation, s.number))
`;

const OBSOLETE_ALIAS = `
  WITH RECURSIVE live_alias(generation, segment) AS (
    SELECT s.generation, s.number FROM display_repairs r
    JOIN segments s ON (s.generation, s.number) = (r.generation, r.segment)
    WHERE (${LIVE_POSITION})
    UNION
    SELECT r.replacement, r.segment FROM display_repairs r JOIN live_alias l USING (generation, segment)
  )
  DELETE FROM display_repairs WHERE (generation, segment) IN (
    SELECT r.generation, r.segment FROM display_repairs r
    WHERE NOT EXISTS (SELECT 1 FROM live_alias l WHERE (l.generation, l.segment) = (r.generation, r.segment))
    LIMIT ?
  )
`;

const RETIRABLE_SEGMENT = `
  SELECT s.generation, s.number, s.file FROM segments s
  WHERE NOT (${LIVE_POSITION})
    AND NOT EXISTS (SELECT 1 FROM display_repairs r WHERE (r.generation, r.segment) = (s.generation, s.number))
    AND NOT EXISTS (SELECT 1 FROM display_repairs r WHERE (r.replacement, r.segment) = (s.generation, s.number))
  ORDER BY s.generation DESC, s.number DESC LIMIT 1
`;

function retireLineageRows(db: Database.Database, lineage: number): boolean {
  const statements = [
    `DELETE FROM turns WHERE (lineage, turnId) IN
      (SELECT lineage, turnId FROM turns WHERE lineage < ? ORDER BY lineage, turnId LIMIT ?)`,
    `DELETE FROM segment_heads WHERE (lineage, number) IN
      (SELECT lineage, number FROM segment_heads WHERE lineage < ? ORDER BY lineage, number LIMIT ?)`,
    `DELETE FROM decoder_index WHERE (lineage, namespace, key) IN
      (SELECT lineage, namespace, key FROM decoder_index WHERE lineage < ? ORDER BY lineage, namespace, key LIMIT ?)`,
  ];
  return statements.map(sql => db.prepare(sql).run(lineage, RETIRE_BATCH).changes).some(changes => changes > 0);
}

function requireSegmentFile(file: string): void {
  if (!SEGMENT_FILE.test(file.replace(/\.tmp$/, ''))) throw new Error('Invalid retired display segment filename');
}

/** The caller holds the exclusive display lease throughout retirement and file deletion. */
export function retireDisplayHistory(db: Database.Database): boolean {
  return db.transaction(() => {
    const head = db.prepare<[], { lineage: number }>('SELECT lineage FROM head WHERE id = 1').get();
    if (!head) return false;
    const lineageRetired = retireLineageRows(db, head.lineage);
    const aliasesRetired = db.prepare(OBSOLETE_ALIAS).run(RETIRE_BATCH).changes > 0;
    const segment = db.prepare<[], RetiredSegment>(RETIRABLE_SEGMENT).get();
    if (!segment) return lineageRetired || aliasesRetired;
    const { generation, number, file } = segment;
    requireSegmentFile(file);
    db.prepare('DELETE FROM display_repair_rows WHERE generation = ? AND segment = ?').run(generation, number);
    db.prepare('DELETE FROM turn_versions WHERE generation = ? AND segment = ?').run(generation, number);
    db.prepare('DELETE FROM segments WHERE generation = ? AND number = ?').run(generation, number);
    db.prepare('INSERT OR IGNORE INTO display_pending_unlink (file) VALUES (?)').run(file);
    return true;
  }).immediate();
}

/** A crashed publisher may have renamed a segment before committing its directory row. */
export function enqueueOrphanDisplaySegment(db: Database.Database, file: string): void {
  if (!SEGMENT_FILE.test(file.replace(/\.tmp$/, ''))) return;
  db.prepare(`
    INSERT OR IGNORE INTO display_pending_unlink (file)
    SELECT ? WHERE NOT EXISTS (SELECT 1 FROM segments WHERE file = ?)
  `).run(file, file);
}

/** Retry a committed removal after a crash, including a crash between unlink and acknowledgement. */
export function unlinkRetiredDisplaySegments(db: Database.Database, directory: string, now = Date.now()): Promise<boolean> {
  const retained = db.prepare('SELECT 1 FROM segments WHERE file = ?');
  return unlinkRetiredFiles(db, directory, 'segment', file => Boolean(retained.get(file)), now);
}

export function enqueueRetiredDecoder(db: Database.Database, file: string): void {
  if (!DECODER_FILE.test(file)) throw new Error('Invalid retired decoder filename');
  db.prepare("INSERT OR IGNORE INTO display_pending_unlink (file, kind) VALUES (?, 'decoder')").run(file);
}

export function unlinkRetiredDisplayDecoders(db: Database.Database, directory: string,
  retained: (file: string) => boolean): Promise<boolean> {
  return unlinkRetiredFiles(db, directory, 'decoder', retained, Date.now());
}

async function unlinkRetiredFiles(db: Database.Database, directory: string, kind: 'decoder' | 'segment',
  retained: (file: string) => boolean, now: number): Promise<boolean> {
  const ready = db.prepare<[string, number, number], { file: string }>(
    'SELECT file FROM display_pending_unlink WHERE kind = ? AND retryAt <= ? ORDER BY retryAt, file LIMIT ?',
  ).all(kind, now, RETIRE_BATCH);
  if (!ready.length) return false;

  const postpone = db.prepare('UPDATE display_pending_unlink SET retryAt = ? WHERE file = ?');
  const done: string[] = [];
  for (const { file } of ready) {
    if (kind === 'segment') requireSegmentFile(file);
    else if (!DECODER_FILE.test(file)) throw new Error('Invalid retired decoder filename');
    if (!retained(file)) {
      try { await rm(join(directory, file), { force: true }); }
      catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== 'EBUSY' && code !== 'EACCES' && code !== 'EPERM') throw error;
        postpone.run(now + UNLINK_RETRY_MS, file);
        continue;
      }
    }
    done.push(file);
  }
  if (done.length) {
    await syncDisplayDirectory(directory);
    const acknowledge = db.prepare('DELETE FROM display_pending_unlink WHERE file = ?');
    db.transaction(() => {
      for (const file of done) acknowledge.run(file);
    }).immediate();
  }
  return true;
}
