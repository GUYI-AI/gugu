/**
 * Where each session's timeline checkpoint lives (one archive file per session, its stored turns beside it).
 *
 * Opening a session folds its record on the fold thread from the last checkpoint (`fold.ts`), which reads it, checks
 * it (version, resume point; anything off means a fold from the start) and writes the next one atomically. A
 * checkpoint is derived data: deleting one only costs the next open a whole fold, on that thread.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { app } from 'electron';

/** 存档目录名。放在 app 自己的 userData 下，与用户的项目目录无关。 */
const DIRECTORY_NAME = 'session-timeline-archive';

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
    rootDir = join(app.getPath('userData'), DIRECTORY_NAME);
  } catch {
    rootDir = null;
  }
  return rootDir;
}

function fileFor(sessionId: string): string | null {
  const dir = root();
  if (!dir) return null;
  // 会话 id 是 uuid；仍然挡一手路径穿越 —— 它会被拼进文件名。
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) return null;
  return join(dir, `${sessionId}.json`);
}
/** Where a session's archive lives; the fold thread reads and writes it there too (`fold.ts`). */
export { fileFor as timelineArchiveFile };

/** Where a session's stored turns live (`turn-store.ts`), beside its archive. */
export function timelineTurnsDir(sessionId: string): string | null {
  const file = fileFor(sessionId);
  return file && file.replace(/\.json$/, '.turns');
}

export async function dropTimelineArchive(sessionId: string): Promise<void> {
  const file = fileFor(sessionId);
  if (!file) return;
  await rm(file, { force: true }).catch(() => {});
  await rm(file.replace(/\.json$/, '.turns'), { recursive: true, force: true }).catch(() => {});
}
