import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { isNotNull } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { dropArchivedSessionDisplay } from './record-timeline';

/**
 * Boot: archived sessions still holding a display (archived before this rule, or open when archived) drop it, one at a
 * time. Space and age play no part: an unarchived session keeps its display however full the disk is (owner 12-04).
 */
export async function sweepArchivedSessionDisplays(): Promise<void> {
  const userData = app.getPath('userData');
  const held = new Set([
    ...await entries(join(userData, 'session-display')),
    ...(await entries(join(userData, 'session-timeline-archive'))).map(name => name.replace(/\.json$/, '')),
  ]);
  if (!held.size) return;
  let dropped = 0;
  for (const { id } of db.select({ id: sessions.id }).from(sessions).where(isNotNull(sessions.archivedAt)).all()) {
    if (held.has(id) && await dropArchivedSessionDisplay(id)) dropped += 1;
  }
  if (dropped) log.info('sessionTimeline: dropped archived session displays at boot', { dropped });
}

async function entries(directory: string): Promise<string[]> {
  try { return await readdir(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
