import { createHash, type Hash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { SessionRecordLocator, SessionRecordResume } from '../contract';
import type { TailResume } from './tail-reader';

type Saved = { version: 2; file: string; lineOffset: number };
type Legacy = { version: 1; path: string; tail: TailResume };

type Prefix = { offset: number; hash: Hash; ino: number };

/** Verify bytes without decoding turns. Only a complete line can end a committed prefix. */
async function prefix(file: string, end: number, ino: number, previous?: Prefix): Promise<Hash | null> {
  const input = await open(file, 'r');
  try {
    if ((await input.stat()).ino !== ino) return null;
    const start = previous?.ino === ino && previous.offset <= end ? previous : undefined;
    const hash = start?.hash.copy() ?? createHash('sha256');
    let at = start?.offset ?? 0;
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, end - at));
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
  private verified?: Prefix;

  constructor(private readonly legacy: SessionRecordLocator['legacyJournal']) {}

  async save(path: string, { ino, lineOffset }: TailResume): Promise<SessionRecordResume | null> {
    const hash = await prefix(path, lineOffset, ino, this.verified);
    if (!hash) return null;
    this.verified = { ino, offset: lineOffset, hash };
    const data: Saved = { version: 2, file: basename(path), lineOffset };
    return { data, fingerprint: hash.copy().digest('hex') };
  }

  async restore(path: string, resume: SessionRecordResume): Promise<TailResume | null> {
    this.verified = undefined;
    const data = resume.data as Saved | Legacy | undefined;
    if (data?.version !== 1 && data?.version !== 2) return null;
    const end = data.version === 1 ? data.tail?.lineOffset : data.lineOffset;
    if (!Number.isSafeInteger(end) || end < 0) return null;
    const info = await stat(path);
    if (end > info.size) return null;
    let expected: string | undefined;
    if (data.version === 2) {
      if (data.file !== basename(path) || typeof resume.fingerprint !== 'string') return null;
      expected = resume.fingerprint;
    } else {
      // v1 had no digest. A rename preserved the file. For a copy, verify the prefix against the original retained
      // by the host. Never open a path supplied by the checkpoint, or accept a different session's original.
      const { tail } = data;
      if (typeof data.path !== 'string' || (data.path !== path && data.path !== this.legacy?.original)) return null;
      if (!(end <= tail.size && tail.size <= info.size)) return null;
      if (info.ino === tail.ino) {
        if (!(info.mtimeMs >= tail.mtimeMs)) return null;
      } else {
        if (!this.legacy || data.path !== this.legacy.original) return null;
        const backup = this.legacy.backup;
        const old = await stat(backup).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (!old || old.ino !== tail.ino || old.size < tail.size || old.mtimeMs < tail.mtimeMs) return null;
        const original = await prefix(backup, end, old.ino);
        if (!original) return null;
        expected = original.digest('hex');
      }
    }
    const hash = await prefix(path, end, info.ino);
    if (!hash || (expected !== undefined && hash.copy().digest('hex') !== expected)) return null;
    this.verified = { ino: info.ino, offset: end, hash };
    // File identity is local to this read. TailReader checks it again before consuming the suffix.
    return { ino: info.ino, size: end, mtimeMs: info.mtimeMs, lineOffset: end };
  }
}
