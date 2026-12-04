import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DisplaySegment, DisplayStore } from '@gugu/session-core/session-record/display-contract';

/** Write the bytes and index of an original, expanded row format. */
export async function writeLegacyDisplayFixture(
  store: DisplayStore, directory: string, segment: DisplaySegment, format: 1 | 2 = 1,
): Promise<void> {
  const path = join(directory, segment.file);
  const lines = (await store.readSegment(segment.number)).map(entry => ({
    text: JSON.stringify(format === 1 ? entry : { ...entry, format }) + '\n', id: entry.turn.id,
  }));
  const body = lines.map(line => line.text).join('');
  await writeFile(path, body);
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const db = new Database(join(directory, 'directory.sqlite'));
  try {
    db.transaction(() => {
      let offset = 0;
      const update = db.prepare('UPDATE turn_versions SET offset = ?, bytes = ?, sha256 = ? WHERE generation = ? AND segment = ? AND turnId = ?');
      for (const { text, id } of lines) {
        const bytes = Buffer.byteLength(text);
        update.run(offset, bytes, sha(text), segment.generation, segment.number, id);
        offset += bytes;
      }
      db.prepare('UPDATE segments SET json = ? WHERE generation = ? AND number = ?').run(
        JSON.stringify({ ...segment, format, logicalBytes: undefined, bytes: offset, sha256: sha(body) }), segment.generation, segment.number,
      );
    })();
  } finally { db.close(); }
}
