import { createHash, type Hash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SessionRecordLocator, SessionRecordResume } from '../contract';
import type { TailResume } from './tail-reader';

type Saved = { version: 2; file: string; lineOffset: number };
type Legacy = { version: 1; path: string; tail: TailResume };

/** Verify bytes without decoding turns. Only a complete line can end a committed prefix. */
async function prefix(file: string, end: number, ino: number): Promise<Hash | null> {
  const input = await open(file, 'r');
  try {
    if ((await input.stat()).ino !== ino) return null;
    const hash = createHash('sha256');
    let at = 0;
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, end));
    while (at < end) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, end - at), at);
      if (!bytesRead) return null;
      at += bytesRead;
      if (at === end && buffer[bytesRead - 1] !== 10) return null;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash;
  } finally { await input.close(); }
}

/**
 * @@@journal-cursor - The journal belongs to the session, wherever its account directory lives. Sign exactly the
 * bytes already delivered, including newlines. A partial line will be read again. While following the file only
 * newly read bytes enter the hash, so saving a checkpoint does not reread even a very long journal.
 */
export class JournalCursor {
  private hash = createHash('sha256');
  private offset = 0;

  constructor(private readonly legacy: SessionRecordLocator['legacyJournal']) {}

  /** The splitter supplies exactly what was decoded, before the read buffer is reused. Reopening the path at
   * save time could sign an earlier fold with a replacement file's bytes, even with the same inode and size. */
  consume(bytes: Buffer, position: number): void {
    if (position === 0) this.hash = createHash('sha256');
    else if (position !== this.offset) throw new Error('Non-contiguous journal read');
    this.hash.update(bytes);
    this.offset = position + bytes.length;
  }

  save(path: string, { lineOffset }: TailResume): SessionRecordResume | null {
    // A truncation to zero has no complete line to pass to consume().
    if (lineOffset === 0) {
      this.hash = createHash('sha256');
      this.offset = 0;
    }
    if (lineOffset !== this.offset) return null;
    const data: Saved = { version: 2, file: basename(path), lineOffset };
    return { data, fingerprint: this.hash.copy().digest('hex') };
  }

  async restore(path: string, resume: SessionRecordResume): Promise<TailResume | null> {
    const data = resume.data as Saved | Legacy | undefined;
    if (data?.version !== 1 && data?.version !== 2) return null;
    const end = data.version === 1 ? data.tail?.lineOffset : data.lineOffset;
    if (!Number.isSafeInteger(end) || end < 0) return null;
    const info = await stat(path);
    if (end > info.size) return null;
    let expected: string;
    if (data.version === 2) {
      if (data.file !== basename(path) || typeof resume.fingerprint !== 'string') return null;
      expected = resume.fingerprint;
    } else {
      // v1 has no digest. Only the retained original can witness the prefix. Inodes can be reused
      // and an in-place rewrite preserves the inode, even after a simple rename.
      if (!this.legacy || data.path !== this.legacy.original) return null;
      const { tail } = data;
      if (!(end <= tail.size && tail.size <= info.size)) return null;
      const backup = this.legacy.backup;
      const old = await stat(backup).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!old || old.ino !== tail.ino || old.size < tail.size || old.mtimeMs < tail.mtimeMs) return null;
      if (old.dev === info.dev && old.ino === info.ino) return null;
      const original = await prefix(backup, end, old.ino);
      if (!original) return null;
      expected = original.digest('hex');
    }
    const hash = await prefix(path, end, info.ino);
    if (!hash || hash.copy().digest('hex') !== expected) return null;
    this.hash = hash;
    this.offset = end;
    // File identity is local to this read. TailReader checks it again before consuming the suffix.
    return { ino: info.ino, size: end, mtimeMs: info.mtimeMs, lineOffset: end };
  }
}
