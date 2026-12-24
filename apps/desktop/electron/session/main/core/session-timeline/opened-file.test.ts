import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPENED_FILE_MAX_BYTES } from '@gugu/session-core/session-record/contract';
import { expect, it, vi } from 'vitest';
import { readOpenedFileChunk } from './opened-file';

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

it.skipIf(process.platform === 'win32')('refuses a named pipe at an opened path at once, without waiting for a writer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opened-fifo-'));
  const fifo = join(dir, 'pipe');
  execFileSync('mkfifo', [fifo]);
  try {
    const outcome = await Promise.race([
      readOpenedFileChunk(fifo, 0, 10).then(() => 'read', (error: Error & { code?: string }) => `refused ${error.code}`),
      new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 3000)),
    ]);
    // A blocked open is let go by opening the pipe's other end.
    if (outcome === 'still waiting') execFileSync('sh', ['-c', `exec 3>"${fifo}"; exec 3>&-`]);
    expect(outcome).toBe('refused not_a_file');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('reads a file larger than the phone previews, part by part: a download takes it whole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opened-large-'));
  const file = join(dir, 'video.mp4');
  const size = OPENED_FILE_MAX_BYTES + 3;
  try {
    await writeFile(file, Buffer.alloc(size, 7));
    expect(await readOpenedFileChunk(file, OPENED_FILE_MAX_BYTES, 10)).toMatchObject({ size, data: Buffer.from([7, 7, 7]).toString('base64') });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('fills a part a disk hands over in pieces: a short one reads as a changed file on the phone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opened-pieces-'));
  const file = join(dir, 'video.mp4');
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  try {
    await writeFile(file, '0123456789');
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      const read = handle.read.bind(handle);
      handle.read = ((buffer: Buffer, offset: number, length: number, position: number) =>
        read(buffer, offset, Math.min(length, 3), position)) as typeof handle.read;
      return handle;
    });
    expect(await readOpenedFileChunk(file, 1, 8)).toMatchObject({ size: 10, data: Buffer.from('12345678').toString('base64') });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
