import { open, stat } from 'node:fs/promises';
import type { SessionRecordSource } from './contract';
import { TIMELINE_ARCHIVE_VERSION } from './timeline';

/**
 * @@@timeline-cost - how much heap loading a timeline takes, the one answer admission asks for (desktop
 * fold-admission.ts); the record's path and bytes and the archive's contents stay here.
 *
 * Loading follows what it reads. A timeline starts from its archive and reads only what the record grew since; without
 * one it reads the whole record. Measured peaks on the server build's fold thread, whole record: 12 MB for 0.14 MB,
 * 39 MB for 10 MB, 67 MB for 30 MB, 117 MB for 103 MB, 247 MB for 269 MB; from an archive: 17 MB for 103 MB with a
 * 2.1 MB archive, 138 MB for 269 MB with 51 MB. A fixed base covers a fresh thread and the collector's slack, which
 * dominate short reads; an archive byte counts three times (its text and the state parsed from it), a record byte once.
 */
export const TIMELINE_COST_BASE_BYTES = 96 * 1024 * 1024;
export const TIMELINE_COST_PER_ARCHIVE_BYTE = 3;
export const TIMELINE_COST_PER_RECORD_BYTE = 1;

/** The archive a load would start from: its size, and how much of the record it already holds. */
export type TimelineArchiveHead = { bytes: number; sourceBytes: number };

export function timelineCostOf(recordBytes: number, archive: TimelineArchiveHead | null): number {
  if (!archive) return TIMELINE_COST_BASE_BYTES + TIMELINE_COST_PER_RECORD_BYTE * recordBytes;
  return TIMELINE_COST_BASE_BYTES + TIMELINE_COST_PER_ARCHIVE_BYTE * archive.bytes
    + TIMELINE_COST_PER_RECORD_BYTE * Math.max(0, recordBytes - archive.sourceBytes);
}

/**
 * The cost of loading `source` from the archive stored at `archiveFile` (written as `JSON.stringify(archive)`), read
 * from disk without reading the record or parsing the archive. A record kept in a database (opencode, hermes) has no
 * file of its own to measure and counts as empty.
 */
export async function timelineCost(source: SessionRecordSource, archiveFile: string | null): Promise<number> {
  const path = await source.recordPath?.().catch(() => null);
  const recordBytes = path ? await stat(path).then(info => info.size, () => 0) : 0;
  return timelineCostOf(recordBytes, archiveFile ? await archiveHead(archiveFile) : null);
}

/** An archive's version and `sourceBytes` lead its text (`archive()` builds them first); one of another version is not
 * restored, so the load reads the whole record. */
async function archiveHead(file: string): Promise<TimelineArchiveHead | null> {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const { size } = await handle.stat();
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(128), 0, 128, 0);
    const head = /^\{"version":(\d+),"sourceBytes":(\d+)/.exec(buffer.toString('utf8', 0, bytesRead));
    if (!head || Number(head[1]) !== TIMELINE_ARCHIVE_VERSION) return null;
    return { bytes: size, sourceBytes: Number(head[2]) };
  } finally {
    await handle.close();
  }
}
