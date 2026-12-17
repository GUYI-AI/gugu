/**
 * Where each session's timeline checkpoint lives: one folder per session, its checkpoint (the record's and the journal's
 * cursors) and its stored turns in it.
 *
 * Opening a session folds its record in the fold process from the last checkpoint (`fold.ts`), which reads it, checks
 * it (version, resume point; anything off means a fold from the start) and writes the next one atomically. A
 * checkpoint is derived data: deleting one only costs the next open a whole fold, on that thread.
 */
import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { sessionDataDir } from '@main/db/session-data-dir';
import { log } from '@main/lib/logger';
import { SESSION_ARCHIVE_DIR } from '../../../../../shared/session-layout';

/** 存档目录名。放在这个账号的会话数据目录下（session-data-dir.ts），与用户的项目目录无关。 */
const DIRECTORY_NAME = SESSION_ARCHIVE_DIR;

let rootDir: string | null = null;
let resolved = false;

/**
 * 存档目录。取不到就返回 null —— **不存档只是慢，不是错**，所以这里不 throw：
 * 一个拿不到 userData 的环境（单测、无头工具）照样应该能打开会话。
 */
function root(): string | null {
  if (resolved) return rootDir;
  resolved = true;
  try {
    rootDir = join(sessionDataDir(), DIRECTORY_NAME);
  } catch {
    rootDir = null;
  }
  return rootDir;
}

function folderFor(sessionId: string): string | null {
  const dir = root();
  if (!dir) return null;
  // 会话 id 是 uuid；仍然挡一手路径穿越 —— 它会被拼进路径。
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null;
  return join(dir, sessionId);
}

/** Where a session's checkpoint lives; the fold process reads and writes it there too (`fold.ts`). */
export function timelineArchiveFile(sessionId: string): string | null {
  const folder = folderFor(sessionId);
  return folder && join(folder, 'checkpoint.json');
}

/** Where a session's stored turns live (`turn-store.ts`), beside its checkpoint. */
export function timelineTurnsDir(sessionId: string): string | null {
  const folder = folderFor(sessionId);
  return folder && join(folder, 'turns');
}

/**
 * The checkpoint and stored turns a build before the folder per session left beside it: derived, so removed. A shared
 * session store split into accounts (`session-data-dir.ts`) brings them along into the account's directory, and they
 * go the first time the session folds. Each removal is logged: the session then folds from the start.
 */
const flatRetired = new Set<string>();
export function retireFlatArchive(sessionId: string): Promise<void> {
  const folder = folderFor(sessionId);
  if (!folder || flatRetired.has(sessionId)) return Promise.resolve();
  flatRetired.add(sessionId);
  const flat = [`${folder}.json`, `${folder}.turns`];
  // The path itself, a link included (`lstat`): only one that is not there is absent; any other failure is reported.
  const present = (path: string) => lstat(path).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  return Promise.all(flat.map(present)).then(async (there) => {
    const found = flat.filter((_, index) => there[index]);
    if (found.length > 0) {
      log.info('Removing a timeline checkpoint a build before the folder per session left: derived data, the session folds from the start', { sessionId, paths: found });
    }
    await Promise.all([rm(flat[0]!, { force: true }), rm(flat[1]!, { recursive: true, force: true })]);
  }).catch((error: unknown) => {
    log.warn('A timeline checkpoint a build before the folder per session left could not be removed', { sessionId, error: String(error) });
  });
}

export async function dropTimelineArchive(sessionId: string): Promise<void> {
  const folder = folderFor(sessionId);
  if (!folder) return;
  flatRetired.delete(sessionId);
  await rm(folder, { recursive: true, force: true }).catch((error: unknown) => {
    log.warn('A session\'s timeline checkpoint folder could not be removed: it stays on disk', { sessionId, folder, error: String(error) });
  });
  await retireFlatArchive(sessionId);
}
