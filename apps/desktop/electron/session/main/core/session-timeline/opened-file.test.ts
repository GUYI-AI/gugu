import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readOpenedFileChunk } from './opened-file';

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
