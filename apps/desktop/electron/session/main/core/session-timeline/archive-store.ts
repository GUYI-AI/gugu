/**
 * Where each session's timeline checkpoint lives: one folder per session, its checkpoint (the record's and the journal's
 * cursors) and its stored turns in it.
 *
 * Opening a session folds its record in the fold process from the last checkpoint (`fold.ts`), which reads it, checks
 * it (version, resume point; anything off means a fold from the start) and writes the next one atomically. A
 * checkpoint is derived data: deleting one only costs the next open a whole fold, on that thread.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { sessionDataDir } from '@main/db/session-data-dir';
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

/** The checkpoint and stored turns a build before the folder per session left beside it: derived, so removed. */
const flatRetired = new Set<string>();
export function retireFlatArchive(sessionId: string): Promise<void> {
  const folder = folderFor(sessionId);
  if (!folder || flatRetired.has(sessionId)) return Promise.resolve();
  flatRetired.add(sessionId);
  return Promise.all([rm(`${folder}.json`, { force: true }), rm(`${folder}.turns`, { recursive: true, force: true })]).then(() => undefined, () => undefined);
}

export async function dropTimelineArchive(sessionId: string): Promise<void> {
  const folder = folderFor(sessionId);
  if (!folder) return;
  flatRetired.delete(sessionId);
  await rm(folder, { recursive: true, force: true }).catch(() => {});
  await retireFlatArchive(sessionId);
}
