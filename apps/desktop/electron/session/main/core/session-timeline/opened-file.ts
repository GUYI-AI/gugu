import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  REMOTE_WORKSPACE_CHUNK_BYTES,
  type SessionpageOpenedFileChunk,
} from '@gugu/session-core/session-record/contract';

/**
 * 手机点开附件卡(#7193)时,机器这一侧:核对、按块读。多大都读:手机预览多大以内是它自己的事,「下载」整份拿走。
 *
 * 只读这条会话**真的**打开过的文件 —— 由调用方先查宿主的那一份记录(`sessions/session-outputs.ts`)。
 * 这不比桌面多给什么:同一份文件此刻就开在这台电脑的会话旁边。工作区之外也照读,
 * 因为 agent 打开的本来就允许在工作区之外(behavior gugu-plugin「在工作区打开文件」),汇报常在临时目录里。
 */

export class OpenedFileError extends Error {
  constructor(
    readonly code: 'not_opened' | 'file_missing' | 'not_a_file',
    message: string
  ) {
    super(message);
    this.name = 'OpenedFileError';
  }
}

/** 读一段。`length` 超过一块按一块读;读到文件尾就短。 */
export async function readOpenedFileChunk(path: string, offset: number, length: number): Promise<SessionpageOpenedFileChunk> {
  // The size and etag are of the file the bytes come from: both from one handle, not a second look up of the path.
  // Non-blocking: a named pipe opens at once (and is told by its stat below) instead of waiting for a writer.
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new OpenedFileError('file_missing', `文件已经不在了:${path}`);
    // A directory opens on POSIX (and is told by its stat below) but not on Windows.
    if (error.code === 'EISDIR') throw new OpenedFileError('not_a_file', `不是一个文件:${path}`);
    throw error;
  });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new OpenedFileError('not_a_file', `不是一个文件:${path}`);
    const start = Math.max(0, Math.min(Math.floor(offset), info.size));
    const want = Math.max(0, Math.min(Math.floor(length), REMOTE_WORKSPACE_CHUNK_BYTES, info.size - start));
    const buffer = Buffer.alloc(want);
    // One read may give less than asked for (network and cloud-synced disks do); only the end of the file makes a part short.
    let read = 0;
    while (read < want) {
      const { bytesRead } = await handle.read(buffer, read, want - read, start + read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    return { size: info.size, etag: `${info.mtimeMs}-${info.size}`, data: buffer.subarray(0, read).toString('base64') };
  } finally {
    await handle.close();
  }
}
