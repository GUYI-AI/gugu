import type Database from 'better-sqlite3';

const RECLAIM_PAGES = 128;
const CHECKPOINT_RETRY_MS = 250;
type PageReclaimResult = { worked: boolean; retryAt?: number };

function pragmaNumber(db: Database.Database, name: string): number {
  return db.pragma(name, { simple: true }) as number;
}

/** Called when old directory rows are retired, on the maintenance worker's exclusive lease. */
export function reclaimDisplayDirectoryPages(db: Database.Database): PageReclaimResult {
  const mode = pragmaNumber(db, 'auto_vacuum');
  if (mode !== 2) return { worked: false };
  const free = pragmaNumber(db, 'freelist_count');
  if (free) {
    db.pragma(`incremental_vacuum(${RECLAIM_PAGES})`);
    return { worked: true };
  }
  const [result] = db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[];
  return result?.busy ? { worked: false, retryAt: Date.now() + CHECKPOINT_RETRY_MS } : { worked: false };
}
