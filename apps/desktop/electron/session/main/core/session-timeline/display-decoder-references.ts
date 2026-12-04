import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { SessionRecordResume } from '@gugu/session-core/session-record';
import { DECODER_ROOT, decoderChildPrefix, decoderFile } from './display-decoder-pins';

type CursorData = {
  generation?: string;
  nativeChildren?: number;
  root?: SessionRecordResume;
  children?: Record<string, SessionRecordResume>;
};
type Mark = { add(file: string): boolean };
const CHILDREN_QUERY = `
  SELECT f.key, f.value, f.scope FROM facts f
  WHERE f.scope IN ('bounded-cursor', 'cursor') AND f.revision <= @revision
    AND f.revision = (
      SELECT max(r.revision) FROM facts r WHERE (r.scope, r.key) = (f.scope, f.key) AND r.revision <= @revision
    )
    AND (f.scope <> 'cursor' OR NOT EXISTS (
      SELECT 1 FROM facts r WHERE r.scope = 'bounded-cursor' AND r.key = f.key AND r.revision <= @revision
    ))
`;

/** Mark references on a private maintenance connection while holding a shared display lease. */
export function markDisplayDecoderReferences(db: Database.Database, directory: string): (file: string) => boolean {
  db.exec('CREATE TEMP TABLE decoder_references (file TEXT PRIMARY KEY) WITHOUT ROWID');
  const add = db.prepare('INSERT OR IGNORE INTO decoder_references VALUES (?)');
  const mark: Mark = { add: name => add.run(name).changes === 1 };
  db.exec('INSERT OR IGNORE INTO decoder_references SELECT file FROM display_decoder_active');
  const snapshot = new Database(db.name, { readonly: true, fileMustExist: true, timeout: 0 });
  try {
    snapshot.exec('BEGIN');
    // An active -children generation can be reused even before its cursor reaches the directory head.
    for (const { file } of snapshot.prepare<[], { file: string }>(`SELECT DISTINCT file FROM display_decoder_active
      WHERE instr(file, '-children.') > 0`).iterate()) {
      const stem = file.slice(0, file.indexOf('.')).replace(/-children$/, '');
      markChildGeneration(mark, directory, stem, file);
    }
    for (const { resume } of snapshot.prepare<[], { resume: string }>(`
      SELECT json_extract(json, '$.resume') AS resume FROM head WHERE json_type(json, '$.resume') = 'object'
      UNION ALL SELECT json_extract(json, '$.from.resume') FROM segments WHERE json_type(json, '$.from.resume') = 'object'
      UNION ALL SELECT json_extract(json, '$.to.resume') FROM segments WHERE json_type(json, '$.to.resume') = 'object'
    `).iterate()) {
      markCursor(mark, directory, DECODER_ROOT, JSON.parse(resume) as SessionRecordResume);
    }
    for (const { stem, child, json } of snapshot.prepare<[], { stem: string; child: string; json: string }>(
      'SELECT stem, child, json FROM display_decoder_child_cursor',
    ).iterate()) {
      markCursor(mark, directory, decoderChildPrefix(stem, child), JSON.parse(json) as SessionRecordResume);
    }
  } finally { snapshot.close(); }
  const known = db.prepare('SELECT 1 FROM decoder_references WHERE file = ?');
  return file => Boolean(known.get(file));
}

function markCursor(mark: Mark, directory: string, stem: string, cursor: SessionRecordResume): void {
  const data = cursor.data as CursorData | undefined;
  if (!data) return;
  if (data.nativeChildren === undefined) {
    if (data.generation !== undefined) mark.add(decoderFile(stem, data.generation));
    return;
  }
  if (data.nativeChildren !== 2 && data.nativeChildren !== 3) throw new Error('Unknown native child cursor version');
  if (data.root) markCursor(mark, directory, stem, data.root);
  for (const [id, child] of Object.entries(data.children ?? {})) {
    markCursor(mark, directory, decoderChildPrefix(stem, id), child);
  }
  if (data.generation !== undefined) {
    const file = decoderFile(`${stem}-children`, data.generation);
    if (mark.add(file)) markChildGeneration(mark, directory, stem, file);
  }
}

function markChildGeneration(mark: Mark, directory: string, stem: string, file: string): void {
  const generation = new Database(join(directory, file), { readonly: true, fileMustExist: true, timeout: 0 });
  try {
    const checkpoint = generation.prepare<[], { value: string }>('SELECT value FROM checkpoint').get();
    const saved = checkpoint && JSON.parse(checkpoint.value) as { state?: { revision: number } } | undefined;
    const revision = saved?.state?.revision;
    if (revision === undefined || !Number.isSafeInteger(revision)) throw new Error('Invalid native child generation checkpoint');
    for (const { key, value, scope } of generation.prepare<{ revision: number }, { key: string; value: string; scope: string }>(
      CHILDREN_QUERY,
    ).iterate({ revision })) {
      const saved = JSON.parse(value) as SessionRecordResume | { cursor: SessionRecordResume };
      const cursor = scope === 'cursor' ? saved as SessionRecordResume : (saved as { cursor: SessionRecordResume }).cursor;
      markCursor(mark, directory, decoderChildPrefix(stem, key), cursor);
    }
  } finally { generation.close(); }
}
